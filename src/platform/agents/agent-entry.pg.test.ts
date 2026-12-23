import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setDb, type Db } from '../db/db.js';
import { TEST_DATABASE_URL, testDb } from '../db/testing.js';
import { agentModelFor } from '../config/config.js';
import { reposInDb } from '../config/repos-store.js';
import { entryWithConnection } from './agent-entry.js';
import { repoAccount } from './repo-agent.js';
import { withActiveRepo, type RepoEntry } from './repo-context.js';

// A repo's entry with another agent connection of its workspace (#1302).
// Invented data: Tienda runs on its Claude account «acme» and also has a
// second one, «equipo», and a Codex account.
describe.skipIf(!TEST_DATABASE_URL)('the entry of a repo with one of its agent connections', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let acme: string;
  let equipo: string;
  let codex: string;
  const REPO = 'acme/tienda';
  const entry: RepoEntry = { productRepo: REPO, productRepoPath: `/repos/${REPO}/repo`, claudeConfigDir: '/claude/acme' };

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  beforeEach(async () => {
    setDb(db);
    for (const table of ['task_levels', 'agent_levels', 'projects', 'workspace_agents', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    const connection = async (integration: string, config: Record<string, unknown>) =>
      String(
        (
          await db
            .insertInto('connections')
            .values({ integration, name: integration, roles: ['agent'], actor_profile: 'service_account', config: JSON.stringify(config) })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id,
      );
    acme = await connection('claude', { account: 'acme', claudeConfigDir: '/claude/acme' });
    equipo = await connection('claude', { account: 'equipo', claudeConfigDir: '/claude/equipo' });
    codex = await connection('codex', { account: 'equipo', codexHome: '/codex/equipo' });
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', default_agent_connection_id: acme })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('workspace_agents')
      .values([acme, equipo, codex].map((connection_id) => ({ workspace_id: workspace, connection_id })))
      .execute();
    await db
      .insertInto('projects')
      .values({ workspace_id: workspace, repo: REPO, config: JSON.stringify(entry) })
      .execute();
    await db
      .insertInto('agent_levels')
      .values([
        { integration: 'claude', account: 'acme', level: 'balanced', model: 'sonnet', effort: 'medium', updated_by: 'ana' },
        { integration: 'claude', account: 'equipo', level: 'balanced', model: 'opus', effort: 'high', updated_by: 'ana' },
      ])
      .execute();
  });

  const runs = (with_: RepoEntry) =>
    withActiveRepo(with_, async () => ({ account: repoAccount().account, model: agentModelFor('plan'), id: with_.agentConnectionId }));

  it("names the workspace's default connection in every repo's entry", async () => {
    // Act
    const [read] = (await reposInDb(db))!;

    // Assert
    expect(read.agentConnectionId).toBe(acme);
  });

  it("runs with another Claude account of the workspace, at that account's levels", async () => {
    // Act
    const other = await entryWithConnection(db, entry, equipo);

    // Assert
    expect(await runs(other)).toEqual({ account: 'equipo', model: 'opus', id: equipo });
  });

  it('runs with the Codex account, without a Claude folder', async () => {
    // Act
    const other = await entryWithConnection(db, entry, codex);

    // Assert
    expect(other.codex).toEqual({ account: 'equipo', home: '/codex/equipo' });
    expect(other.claudeConfigDir).toBeUndefined();
    expect(other.agentConnectionId).toBe(codex);
  });

  it("runs with a gateway's account, by its name, without the default's folder (#1302)", async () => {
    // Arrange
    const gateway = String(
      (
        await db
          .insertInto('connections')
          .values({
            integration: 'claude',
            name: 'Claude · gateway',
            roles: ['agent'],
            actor_profile: 'service_account',
            credential_kind: 'gateway',
            config: JSON.stringify({ account: 'gateway-1', baseUrl: 'https://gateway.example.com' }),
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id,
    );
    const workspace = (await db.selectFrom('workspaces').select('id').executeTakeFirstOrThrow()).id;
    await db.insertInto('workspace_agents').values({ workspace_id: workspace, connection_id: gateway }).execute();

    // Act
    const other = await entryWithConnection(db, entry, gateway);

    // Assert
    expect(other.claudeConfigDir).toBeUndefined();
    expect((await runs(other)).account).toBe('gateway-1');
    expect((await entryWithConnection(db, other, acme)).claudeAccount).toBeUndefined();
  });

  it("is the workspace's default agent when the connection is gone", async () => {
    // Act
    const other = await entryWithConnection(db, entry, '999999');

    // Assert
    expect(await runs(other)).toEqual({ account: 'acme', model: 'sonnet', id: acme });
  });

  it("leaves a repo outside the database's workspaces as it is", async () => {
    // Arrange
    const outside: RepoEntry = { productRepo: 'acme/otra', productRepoPath: '/repos/acme/otra/repo' };

    // Act
    const other = await entryWithConnection(db, outside, equipo);

    // Assert
    expect(other).toBe(outside);
  });
});
