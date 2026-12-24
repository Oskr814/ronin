import { createHash, randomBytes, randomInt } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { CentralRuns, RunnersTable } from '@platform/db/schema.js';
import { DomainError } from '@platform/errors.js';
import { LOST_MS, type Joined, type MachineState, type RunnerOrders } from '@platform/runners/protocol.js';
import type { RunnerView } from './types.js';

// The machines that run a workspace's work (#1340). Everything here is
// about one workspace's: nothing reads or changes a runner of another.

export class RunnerError extends DomainError {}

const CODE_MS = 15 * 60_000;
const MAX_NAME = 40;
const MAX_SLOTS = 8;
// Without 0/O, 1/I/L: a code is read from a screen and typed in another.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function newCode(): string {
  const part = () => Array.from({ length: 5 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

  return `RNR-${part()}-${part()}`;
}

const pausedBy = (row: { paused_at: Date | null; machine_paused_at: Date | null }): RunnerOrders['paused'] => [
  ...(row.paused_at ? (['dashboard'] as const) : []),
  ...(row.machine_paused_at ? (['machine'] as const) : []),
];

function viewOf(row: Selectable<RunnersTable>, running: string[], now: Date): RunnerView {
  const alive = row.last_seen_at !== null && now.getTime() - row.last_seen_at.getTime() < LOST_MS;
  const codeWorks = row.code_expires_at !== null && row.code_expires_at > now;

  return {
    id: String(row.id),
    name: row.name,
    slots: row.slots,
    state: !row.joined_at ? 'waiting' : alive ? 'connected' : 'lost',
    codeUntil: codeWorks ? row.code_expires_at!.toISOString() : null,
    lastSeenAt: row.last_seen_at?.toISOString() ?? null,
    machine: row.machine,
    paused: pausedBy(row),
    running,
  };
}

export async function workspaceIdOf(db: Db, slug: string): Promise<string> {
  const row = await db.selectFrom('workspaces').select('id').where('slug', '=', slug).executeTakeFirst();
  if (!row) throw new RunnerError(`No hay un workspace ${slug}.`, { status: 404 });

  return String(row.id);
}

export async function listRunners(db: Db, workspaceId: string, now = new Date()): Promise<RunnerView[]> {
  const rows = await db.selectFrom('runners').selectAll().where('workspace_id', '=', workspaceId).orderBy('id').execute();

  const runs = await db
    .selectFrom('runner_runs')
    .innerJoin('runners', 'runners.id', 'runner_runs.runner_id')
    .select(['runner_runs.runner_id', sql<string>`runner_runs.launch->>'label'`.as('label')])
    .where('runners.workspace_id', '=', workspaceId)
    .where('runner_runs.claimed_at', 'is not', null)
    .orderBy('runner_runs.id')
    .execute();

  return rows.map((row) =>
    viewOf(
      row,
      runs.filter((run) => run.runner_id === row.id).map((run) => run.label),
      now,
    ),
  );
}

export async function addRunner(
  db: Db,
  workspaceId: string,
  input: Record<string, unknown>,
  by: string,
  now = new Date(),
): Promise<{ id: string; name: string; code: string }> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const slots = input.slots;
  if (!name) throw new RunnerError('Falta el nombre del runner.');
  if (name.length > MAX_NAME) throw new RunnerError(`El nombre va hasta ${MAX_NAME} caracteres.`);
  if (typeof slots !== 'number' || !Number.isInteger(slots) || slots < 1 || slots > MAX_SLOTS) throw new RunnerError(`Los turnos van de 1 a ${MAX_SLOTS}.`);

  const code = newCode();
  const row = await db
    .insertInto('runners')
    .values({
      workspace_id: workspaceId,
      name,
      slots,
      code_hash: hash(code),
      code_expires_at: new Date(now.getTime() + CODE_MS).toISOString(),
      created_by: by,
    })
    .onConflict((oc) => oc.columns(['workspace_id', 'name']).doNothing())
    .returning('id')
    .executeTakeFirst();
  if (!row) throw new RunnerError(`Ya hay un runner ${name} en este workspace.`, { status: 409 });

  return { id: String(row.id), name, code };
}

const CENTRAL: readonly unknown[] = ['any', 'busy', 'never'] satisfies CentralRuns[];

export async function centralRuns(db: Db, workspaceId: string): Promise<CentralRuns> {
  const row = await db.selectFrom('workspaces').select('central_runs').where('id', '=', workspaceId).executeTakeFirstOrThrow();

  return row.central_runs;
}

export async function setCentralRuns(db: Db, workspaceId: string, use: unknown): Promise<{ from: CentralRuns; to: CentralRuns }> {
  if (!CENTRAL.includes(use)) throw new RunnerError('Ese uso del nodo central no existe.');

  const from = await centralRuns(db, workspaceId);
  const to = use as CentralRuns;
  await db.updateTable('workspaces').set({ central_runs: to }).where('id', '=', workspaceId).execute();

  return { from, to };
}

// The ones asked to try their agent's install again (#1381), until their
// next beat. In memory: the page and the machines reach the same process.
const toInstall = new Set<string>();

export async function askInstall(db: Db, workspaceId: string, id: string): Promise<void> {
  const row = await db.selectFrom('runners').select('id').where('workspace_id', '=', workspaceId).where('id', '=', id).executeTakeFirst();
  if (!row) throw missing();
  toInstall.add(String(row.id));
}

const missing = () => new RunnerError('Ese runner ya no existe.', { status: 404 });

// Another code for one whose machine hasn't joined: the one before stops working.
export async function renewCode(db: Db, workspaceId: string, id: string, now = new Date()): Promise<string> {
  const code = newCode();
  const row = await db
    .updateTable('runners')
    .set({ code_hash: hash(code), code_expires_at: new Date(now.getTime() + CODE_MS).toISOString() })
    .where('workspace_id', '=', workspaceId)
    .where('id', '=', id)
    .where('joined_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  if (!row) throw new RunnerError('Ese runner ya se conectó o ya no existe.', { status: 409 });

  return code;
}

// Its credential goes with it: the machine's next call is refused.
export async function removeRunner(db: Db, workspaceId: string, id: string): Promise<string> {
  const row = await db.deleteFrom('runners').where('workspace_id', '=', workspaceId).where('id', '=', id).returning('name').executeTakeFirst();
  if (!row) throw missing();

  return row.name;
}

export async function pauseRunner(db: Db, workspaceId: string, id: string, paused: boolean, now = new Date()): Promise<string> {
  const row = await db
    .updateTable('runners')
    .set({ paused_at: paused ? now.toISOString() : null })
    .where('workspace_id', '=', workspaceId)
    .where('id', '=', id)
    .returning('name')
    .executeTakeFirst();
  if (!row) throw missing();

  return row.name;
}

// From the machine: its code for its credential, once. One statement, so two
// machines with the same code can't both get in.
export async function joinRunner(db: Db, code: string, machine: MachineState, now = new Date()): Promise<Joined> {
  const secret = randomBytes(32).toString('base64url');
  const at = now.toISOString();
  const row = await db
    .updateTable('runners')
    .from('workspaces')
    .whereRef('workspaces.id', '=', 'runners.workspace_id')
    .set({ secret_hash: hash(secret), code_hash: null, code_expires_at: null, joined_at: at, last_seen_at: at, machine: JSON.stringify(machine) })
    .where('runners.code_hash', '=', hash(code.trim().toUpperCase()))
    .where('runners.code_expires_at', '>', now)
    .returning(['runners.name', 'workspaces.name as workspace'])
    .executeTakeFirst();
  if (!row) throw new RunnerError('Ese código no sirve: ya se usó o venció. En Ajustes → Workspaces → Runners se crea otro.', { status: 403 });

  return { secret, name: row.name, workspace: row.workspace };
}

// From the machine, with its credential: null when it was removed.
async function fromMachine(
  db: Db,
  secret: string,
  change: { last_seen_at: string; machine?: string; machine_paused_at?: string | null },
): Promise<(RunnerOrders & { id: string }) | null> {
  if (!secret) return null;

  const row = await db
    .updateTable('runners')
    .from('workspaces')
    .whereRef('workspaces.id', '=', 'runners.workspace_id')
    .set(change)
    .where('runners.secret_hash', '=', hash(secret))
    .returning(['runners.id', 'runners.name', 'runners.slots', 'runners.paused_at', 'runners.machine_paused_at', 'workspaces.name as workspace'])
    .executeTakeFirst();

  return row ? { id: String(row.id), name: row.name, workspace: row.workspace, slots: row.slots, paused: pausedBy(row) } : null;
}

export async function beatRunner(db: Db, secret: string, machine: MachineState, now = new Date()): Promise<RunnerOrders | null> {
  const said = await fromMachine(db, secret, { last_seen_at: now.toISOString(), machine: JSON.stringify(machine) });
  if (!said) return null;

  const { id, ...orders } = said;

  return { ...orders, ...(toInstall.delete(id) ? { install: true } : {}) };
}

export async function pauseFromMachine(db: Db, secret: string, paused: boolean, now = new Date()): Promise<RunnerOrders | null> {
  const said = await fromMachine(db, secret, { last_seen_at: now.toISOString(), machine_paused_at: paused ? now.toISOString() : null });
  if (!said) return null;

  const { id: _, ...orders } = said;

  return orders;
}

// Whose credential it is: what a run is asked for and told with. Null when it was removed.
export async function machineOf(db: Db, secret: string): Promise<{ id: string; workspaceId: string; paused: boolean } | null> {
  if (!secret) return null;

  const row = await db
    .selectFrom('runners')
    .select(['id', 'workspace_id', 'paused_at', 'machine_paused_at'])
    .where('secret_hash', '=', hash(secret))
    .executeTakeFirst();

  return row ? { id: row.id, workspaceId: row.workspace_id, paused: pausedBy(row).length > 0 } : null;
}
