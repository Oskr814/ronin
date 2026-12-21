import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { seal } from '@platform/crypto/sealed.js';
import {
  claudeConnectionOf,
  codeCredential,
  migrateCredentials,
  openCredential,
  readiness,
  setConnectionCredential,
  workspacesReadiness,
} from './credentials.js';

// The slug of the workspace these tests make (#662: none is special).
const WORKSPACE_SLUG = 'default';

const KEY = 'clave-de-las-conexiones';
const SESSION = 'firma-del-tablero';
const CLAUDE_PURPOSE = 'claude-account-token';

// The workspace's integrations by role (#501), against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('the integrations of a workspace', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let github: string;
  let claude: string;
  let workspace: string;

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of [
      'events',
      'claude_account_tokens',
      'agent_levels',
      'agent_models',
      'workspace_agents',
      'projects',
      'workspaces',
      'connections',
    ] as const)
      await db.deleteFrom(table).execute();

    const connection = async (integration: string, roles: Array<'issues' | 'code' | 'agent'>, config: Record<string, unknown>, kind: string) =>
      (
        await db
          .insertInto('connections')
          .values({
            integration,
            name: `${integration} de prueba`,
            roles,
            actor_profile: integration === 'github' ? 'service_account' : null,
            credential_kind: kind,
            config: JSON.stringify(config),
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    github = await connection('github', ['issues', 'code'], { tokenEnv: 'RONIN_GITHUB_TOKEN' }, 'token');
    claude = await connection('claude', ['agent'], { account: 'default' }, 'subscription');
    workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: WORKSPACE_SLUG, name: 'ronin', code_connection_id: github, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('workspace_agents').values({ workspace_id: workspace, connection_id: claude }).execute();
    await db.insertInto('projects').values({ workspace_id: workspace, repo: 'acme/tienda', config: '{}' }).execute();
  });

  describe('readiness', () => {
    it('needs a code connection and an agent with their credentials, and issues chosen', async () => {
      const before = await readiness(db, KEY, 'acme/tienda');

      await setConnectionCredential(db, github, 'ghp_token', KEY, 'test');
      await setConnectionCredential(db, claude, 'sk-ant-oat-token', KEY, 'test');
      const withCredentials = await readiness(db, KEY, 'acme/tienda');
      await db.updateTable('workspaces').set({ issues_connection_id: github }).execute();
      const chosen = await readiness(db, KEY, 'acme/tienda');

      expect(before).toEqual({ ready: false, missing: ['code', 'issues', 'agent'] });
      expect(withCredentials).toEqual({ ready: false, missing: ['issues'] });
      expect(chosen).toEqual({ ready: true, missing: [] });
    });

    it('needs the key, and counts nothing a credential sealed with another opens', async () => {
      await setConnectionCredential(db, github, 'ghp_token', 'otra-clave', 'test');
      await db.updateTable('workspaces').set({ issues_connection_id: github }).execute();

      const [withoutKey, withThisKey] = await Promise.all([readiness(db, '', 'acme/tienda'), readiness(db, KEY, 'acme/tienda')]);

      expect(withoutKey.missing).toEqual(['key', 'code', 'agent']);
      expect(withThisKey.missing).toEqual(['code', 'agent']);
    });

    it('needs everything for a repo without a workspace yet, and leaves out a disabled connection', async () => {
      await setConnectionCredential(db, github, 'ghp_token', KEY, 'test');
      await setConnectionCredential(db, claude, 'sk-ant-oat-token', KEY, 'test');
      await db.updateTable('workspaces').set({ issues_connection_id: github }).execute();
      await db.updateTable('connections').set({ disabled_at: new Date() }).where('id', '=', claude).execute();

      const [unknown, disabled] = await Promise.all([readiness(db, KEY, 'acme/otro'), readiness(db, KEY, 'acme/tienda')]);

      expect(unknown.missing).toEqual(['code', 'issues', 'agent']);
      expect(disabled.missing).toEqual(['agent']);
    });
  });

  it('seals a credential under the key, and says who set it but never the value', async () => {
    await setConnectionCredential(db, github, 'ghp_secreto', KEY, 'ana-dev');

    const row = await db.selectFrom('connections').select('credential_sealed').where('id', '=', github).executeTakeFirstOrThrow();
    const events = await db.selectFrom('events').select(['kind', 'payload']).where('connection_id', '=', github).execute();

    expect(row.credential_sealed).not.toContain('ghp_secreto');
    expect(openCredential(row.credential_sealed, KEY)).toBe('ghp_secreto');
    expect(await codeCredential(db, KEY)).toBe('ghp_secreto');
    expect(events).toEqual([{ kind: 'connection.credential_set', payload: { by: 'ana-dev' } }]);
    expect(JSON.stringify(events)).not.toContain('ghp_secreto');
  });

  // #1137: the default agent says what model each level is before taking work.
  describe('the levels of the default agent', () => {
    const ready = async () => {
      await setConnectionCredential(db, github, 'ghp_token', KEY, 'test');
      await setConnectionCredential(db, claude, 'sk-ant-oat-token', KEY, 'test');
      await db.updateTable('workspaces').set({ issues_connection_id: github, default_agent_connection_id: claude }).execute();
    };
    const level = (level: string, model: string) => ({ integration: 'claude', account: 'default', level, model, effort: 'medium', updated_by: 'test' });

    it('takes no work while Rápido, Equilibrado or Avanzado has no model, and Ultra is optional', async () => {
      await ready();
      await db
        .insertInto('agent_levels')
        .values([level('fast', 'sonnet'), level('balanced', 'sonnet')])
        .execute();

      const without = await readiness(db, KEY, 'acme/tienda');
      await db.insertInto('agent_levels').values(level('advanced', 'opus')).execute();
      const mapped = await readiness(db, KEY, 'acme/tienda');

      expect(without).toEqual({ ready: false, missing: ['levels'] });
      expect(mapped).toEqual({ ready: true, missing: [] });
    });

    it('says which levels wait because the account no longer has their model, once the agent listed its models', async () => {
      await ready();
      await db
        .insertInto('agent_levels')
        .values([level('fast', 'sonnet'), level('balanced', 'sonnet'), level('advanced', 'opus-viejo')])
        .execute();

      const unread = (await workspacesReadiness(db, KEY))[0].waiting;
      await db
        .insertInto('agent_models')
        .values({
          integration: 'claude',
          account: 'default',
          models: JSON.stringify([{ value: 'sonnet' }, { value: 'opus' }]),
          measured_at: new Date().toISOString(),
          tried_at: new Date().toISOString(),
        })
        .execute();
      const [after] = await workspacesReadiness(db, KEY);

      expect(unread).toEqual([]);
      expect(after.ready).toBe(true);
      expect(after.waiting).toEqual([{ level: 'advanced', model: 'opus-viejo', integration: 'claude', account: 'default' }]);
    });
  });

  describe('migrateCredentials', () => {
    it("moves the GitHub token from .env and each account's Claude token in, once", async () => {
      await db
        .insertInto('claude_account_tokens')
        .values({ account: 'default', token: seal('sk-ant-oat-viejo', SESSION, CLAUDE_PURPOSE), updated_by: 'ana-dev', updated_at: new Date().toISOString() })
        .execute();
      const from = { key: KEY, env: { RONIN_GITHUB_TOKEN: 'ghp_de_env' }, sessionSecret: SESSION, claudeTokenPurpose: CLAUDE_PURPOSE };

      const first = await migrateCredentials(db, from);
      const again = await migrateCredentials(db, { ...from, env: { RONIN_GITHUB_TOKEN: 'ghp_otro' } });

      expect(first).toEqual(['github de prueba', 'claude de prueba']);
      expect(again).toEqual([]);
      expect(await codeCredential(db, KEY)).toBe('ghp_de_env');
      expect(openCredential((await claudeConnectionOf(db, 'default'))!.credential_sealed, KEY)).toBe('sk-ant-oat-viejo');
    });

    it('names who handed the token, when it is not .env', async () => {
      await migrateCredentials(db, {
        key: KEY,
        env: { RONIN_GITHUB_TOKEN: 'gho_del_dev' },
        envSource: 'gh auth token (modo personal)',
        sessionSecret: SESSION,
        claudeTokenPurpose: CLAUDE_PURPOSE,
      });

      const events = await db.selectFrom('events').select('payload').where('connection_id', '=', github).execute();
      expect(events).toEqual([{ payload: { by: 'gh auth token (modo personal)' } }]);
    });

    it("moves each Linear key repos.json names from .env, and nothing it doesn't find", async () => {
      const linear = async (env: string) =>
        (
          await db
            .insertInto('connections')
            .values({
              integration: 'linear',
              name: `Linear · ${env}`,
              roles: ['issues'],
              credential_kind: 'api_key',
              config: JSON.stringify({ apiKeyEnv: env }),
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id;
      const [northwind, contoso] = [await linear('LINEAR_API_KEY_NORTHWIND'), await linear('LINEAR_API_KEY_CONTOSO')];

      const moved = await migrateCredentials(db, {
        key: KEY,
        env: { LINEAR_API_KEY_NORTHWIND: 'lin_de_env' },
        sessionSecret: SESSION,
        claudeTokenPurpose: CLAUDE_PURPOSE,
      });

      const rows = await db.selectFrom('connections').select(['id', 'credential_sealed']).where('integration', '=', 'linear').execute();
      expect(moved).toEqual(['Linear · LINEAR_API_KEY_NORTHWIND']);
      expect(openCredential(rows.find((r) => r.id === northwind)!.credential_sealed, KEY)).toBe('lin_de_env');
      expect(rows.find((r) => r.id === contoso)!.credential_sealed).toBeNull();
    });

    it('moves nothing without the key, nor a token that is not there', async () => {
      const withoutKey = await migrateCredentials(db, {
        key: '',
        env: { RONIN_GITHUB_TOKEN: 'ghp_de_env' },
        sessionSecret: SESSION,
        claudeTokenPurpose: CLAUDE_PURPOSE,
      });
      const withoutToken = await migrateCredentials(db, { key: KEY, env: {}, sessionSecret: SESSION, claudeTokenPurpose: CLAUDE_PURPOSE });

      expect([withoutKey, withoutToken]).toEqual([[], []]);
    });
  });
});
