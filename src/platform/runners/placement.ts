import { sql } from 'kysely';
import type { CentralRuns } from '../db/schema.js';
import type { Db } from '../db/db.js';
import { LOST_MS, type MachineState, type RemoteLaunch } from './protocol.js';

// Where a run goes (#1340): to the least loaded of its workspace's runners
// with a free slot, or to the central node, as the workspace wants it used.

// Over this, a machine that already has a run takes no other, whatever its slots say.
const FULL = 0.9;

const ago = (now: Date, ms: number) => new Date(now.getTime() - ms);

// `wait`: the workspace doesn't use the central node and no runner can take
// it yet. `nobody`: nor will, since none of its runners could start it.
export type Placed = { runner: { id: string; name: string }; run: string } | 'central' | 'wait' | 'nobody';

interface Machine {
  id: string;
  name: string;
  slots: number;
  runs: number;
  machine: MachineState | null;
}

const used = (m: MachineState | null) => (m ? Math.max(m.cpu, m.memTotalBytes ? m.memUsedBytes / m.memTotalBytes : 0) : 0);
const loadOf = (r: Machine) => Math.max(r.runs / r.slots, used(r.machine));

// The one with the most room; null when none has any.
export function lightest(machines: Machine[]): Machine | null {
  const free = machines.filter((r) => r.runs < r.slots && (r.runs === 0 || used(r.machine) < FULL));

  return free.sort((a, b) => loadOf(a) - loadOf(b) || b.slots - b.runs - (a.slots - a.runs))[0] ?? null;
}

export interface PlaceOptions {
  // The runners that couldn't do it.
  except?: ReadonlySet<string>;
  // The ones that left it halfway: only a workspace without the central node waits for them.
  away?: ReadonlySet<string>;
  // How loaded the central node is, from 0 to 1.
  centralLoad?: () => number;
  now?: Date;
}

// The rows stay locked meanwhile, so two runs can't take the same slot.
export async function placeRun(
  db: Db,
  launch: RemoteLaunch,
  { except = new Set(), away = new Set(), centralLoad = () => 1, now = new Date() }: PlaceOptions = {},
): Promise<Placed> {
  // A run nobody waits for any more (its process died): out of the way, and
  // its machine is told to stop it.
  await db.deleteFrom('runner_runs').where('waited_at', '<', ago(now, LOST_MS)).execute();

  return db.transaction().execute(async (trx) => {
    const all = await trx
      .selectFrom('runners')
      .innerJoin('projects', 'projects.workspace_id', 'runners.workspace_id')
      .innerJoin('workspaces', 'workspaces.id', 'runners.workspace_id')
      .select(['runners.id', 'runners.name', 'runners.slots', 'runners.machine', 'workspaces.central_runs'])
      .select(
        sql<boolean>`runners.last_seen_at > ${ago(now, LOST_MS)} and runners.paused_at is null and runners.machine_paused_at is null and runners.machine->'program' is null`.as(
          'ready',
        ),
      )
      .where('projects.repo', '=', launch.repo)
      .where('projects.archived_at', 'is', null)
      .where('runners.joined_at', 'is not', null)
      .orderBy('runners.id')
      .forUpdate('runners')
      .execute();
    if (!all.length) return 'central';

    const central: CentralRuns = all[0].central_runs;
    const able = all.filter((r) => !except.has(r.id) && (central === 'never' || !away.has(r.id)));
    if (!able.length) return central === 'never' ? 'nobody' : 'central';

    const busy = await trx
      .selectFrom('runner_runs')
      .select(['runner_id', sql<number>`count(*)::int`.as('runs')])
      .groupBy('runner_id')
      .execute();
    const best = lightest(able.filter((r) => r.ready).map((r) => ({ ...r, runs: busy.find((b) => b.runner_id === r.id)?.runs ?? 0 })));
    if (!best) return central === 'never' ? 'wait' : 'central';
    if (central === 'any' && centralLoad() < loadOf(best)) return 'central';

    const row = await trx
      .insertInto('runner_runs')
      .values({ runner_id: best.id, run_id: launch.runId, launch: JSON.stringify(launch), waited_at: now.toISOString() })
      .returning('id')
      .executeTakeFirstOrThrow();

    return { runner: { id: best.id, name: best.name }, run: row.id };
  });
}
