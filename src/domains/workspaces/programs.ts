import { sql } from 'kysely';
import { Hono } from 'hono';
import type { DashboardEnv } from '@domains/access/types.js';
import { BLOCK_QUOTA } from '@domains/model/keys.js';
import { programKinds } from '@platform/agents/program/pins.js';
import { cancelInstall, missingProgram, programsStatus, startInstall } from '@platform/agents/program/programs.js';
import type { ProgramStatus } from '@platform/agents/program/state.js';
import { getDb, type Db } from '@platform/db/db.js';
import { adminsOnly, onError, onlyJson } from '@platform/http/middleware.js';
import { record, SettingsError } from './settings.js';

// The agents' programs, for the dashboard (#1381). Under /api/programs:
//   GET  /                  how each one is, for everybody: the notice above every page
//   POST /<agent>/install   admins only; it goes on by itself
//   POST /<agent>/cancel    admins only

export interface ProgramView extends ProgramStatus {
  // An account is connected: ronin installs it on its own.
  used: boolean;
  // The works that wait for it.
  waiting: number;
}

// The agents with an account connected, among those ronin installs. A Codex
// login is a folder and not a credential here: its account is a workspace's.
export async function agentsInUse(db: Db): Promise<string[]> {
  const rows = await db
    .selectFrom('connections')
    .select('integration')
    .distinct()
    .where('integration', 'in', programKinds())
    .where((eb) =>
      eb.or([
        eb('credential_sealed', 'is not', null),
        eb.and([
          eb('integration', '=', 'codex'),
          eb('disabled_at', 'is', null),
          eb.exists(eb.selectFrom('workspace_agents').select('connection_id').whereRef('connection_id', '=', 'connections.id')),
        ]),
      ]),
    )
    .execute();

  return rows.map((r) => r.integration);
}

async function waitingFor(db: Db, kind: string): Promise<number> {
  const row = await db
    .selectFrom('blocks')
    .select((eb) => eb.fn.countAll().as('n'))
    .where('reason', '=', BLOCK_QUOTA)
    .where('resolved_at', 'is', null)
    .where(sql<string>`unblock->>'resource'`, 'like', `${kind}:%`)
    .executeTakeFirst();

  return Number(row?.n ?? 0);
}

export async function programsView(db: Db): Promise<{ programs: ProgramView[] }> {
  const all = await programsStatus();
  const inUse = all.some((p) => p.step !== 'installed') ? await agentsInUse(db) : [];

  const programs = all.map(async (p) => {
    if (p.step === 'installed') return { ...p, used: true, waiting: 0 };
    const used = inUse.includes(p.kind);

    return { ...p, used, waiting: used ? await waitingFor(db, p.kind) : 0 };
  });

  return { programs: await Promise.all(programs) };
}

// Before an account is connected: its page asks for it first.
export function requireProgram(kind: string): void {
  const name = missingProgram(kind);
  if (name) throw new SettingsError(`Falta instalar ${name}: se instala en esta misma página.`, { status: 409 });
}

export function programsRoutes(deps: { installed: (kind: string) => Promise<void> }) {
  const admins = adminsOnly('solo los administradores instalan los agentes');
  const known = (kind: string) => {
    if (!programKinds().includes(kind)) throw new SettingsError('Ese agente no se instala desde ronin.', { status: 404 });
    return kind;
  };

  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/', async (c) => c.json(await programsView(getDb()), 200))
    .post('/:kind/install', admins, onlyJson, async (c) => {
      const kind = known(c.req.param('kind'));
      const name = missingProgram(kind);
      if (name) {
        await startInstall(kind, {
          auto: (await agentsInUse(getDb())).includes(kind),
          onEnd: (end) => (end === 'installed' ? deps.installed(kind) : undefined),
        });
        await record({ login: c.env.session.login, what: `Agentes · ${name}`, from: 'sin instalar', to: 'se pidió instalar' });
      }

      return c.json(await programsView(getDb()), 200);
    })
    .post('/:kind/cancel', admins, onlyJson, async (c) => {
      cancelInstall(known(c.req.param('kind')));

      return c.json(await programsView(getDb()), 200);
    });
}
