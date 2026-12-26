import { sql } from 'kysely';
import type { Querier } from '@domains/model/work/types.js';
import type { Level } from '@platform/config/levels.js';

// What a work runs with when it's delegated choosing it (#1137): an agent
// connection of its workspace, and a level of that agent's account or a
// model outside its levels. Read by platform/agents/work-run.ts. Delegated
// again without choosing, it's the workspace's again. An agent alone runs at
// the workspace's level.
export interface RunChoice {
  agent: string;
  level?: Level;
  model?: string;
}

export async function writeWorkRun(db: Querier, workId: string, run: RunChoice | null | undefined): Promise<void> {
  const chosen = run?.model ? { model: run.model } : run?.level ? { level: run.level } : null;
  const options = chosen ? sql<string>`options || ${JSON.stringify({ run: chosen })}::jsonb` : sql<string>`options - 'run'`;

  await db
    .updateTable('works')
    .set({ options, agent_connection_id: run?.agent ?? null })
    .where('id', '=', workId)
    .execute();
}
