import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { CodexAccountRead } from '@platform/integrations/codex/account.js';

const at = vi.hoisted(() => ({
  log: [] as Array<{ what: string; from: string; to: string }>,
  read: null as null | (() => Promise<CodexAccountRead>),
  launched: [] as Array<[string, unknown]>,
}));
// Its models are asked in the runner (#1019): here, only that they were.
vi.mock('@platform/workers/worker-launch.js', () => ({
  launchWorker: (name: string, request: unknown) => void at.launched.push([name, request]),
}));
vi.mock('../settings.js', async (original) => ({
  ...(await original<object>()),
  record: async (entry: { what: string; from: string; to: string }) => void at.log.push({ what: entry.what, from: entry.from, to: entry.to }),
}));
// Asking codex for the windows is the app-server's (account.test.ts): here, what it answered.
vi.mock('@platform/integrations/codex/account.js', async (original) => ({
  ...(await original<object>()),
  readCodexAccount: async () => at.read!(),
}));

const getDb = useTestDb(['events', 'quotas', 'workspace_agents', 'projects', 'workspaces', 'connections', 'agent_models']);
const { codexAccountsView, measureCodexAccount, removeWorkspaceCodex, startWorkspaceCodexLogin, useWorkspaceCodex, codexLoginState } =
  await import('../codex-accounts.js');
const { workspaceAgent } = await import('../manage.js');
const { listWorkspaces } = await import('../workspaces.js');
const { recordLoginLost } = await import('@platform/agents/agent-login.js');
const { agentModelsOf } = await import('@platform/agents/agent-models.js');
const { recordCodexLimit } = await import('@platform/integrations/codex/quota.js');
const { forgetCodexLogins } = await import('@platform/integrations/codex/login.js');
const { installFakeCodex, scriptCodex } = await import('@platform/integrations/codex/simulator/fake-codex.js');

const fake = installFakeCodex();
const mutable = config as unknown as { codexCommand: string };
const saved = { command: mutable.codexCommand, home: process.env.CODEX_HOME };
const PRINTED = [
  '1. Open this link in your browser',
  '   https://auth.openai.com/codex/device',
  '2. Enter this one-time code (expires in 15 minutes)',
  '   K7QF-2M9XA',
];
const jwt = (claims: object) => `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.firma`;
let codexDir: string;
let claude: string;

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
};
const agentsOf = async (slug: string) => (await listWorkspaces(getDb())).find((w) => w.slug === slug)!.agents;

async function workspace(slug: string, name: string, agents: string[] = []): Promise<void> {
  const db = getDb();
  const { id } = await db.insertInto('workspaces').values({ slug, name, issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow();
  for (const agent of agents) await db.insertInto('workspace_agents').values({ workspace_id: id, connection_id: agent }).execute();
  if (agents[0]) await db.updateTable('workspaces').set({ default_agent_connection_id: agents[0] }).where('id', '=', id).execute();
}

async function codexAccount(account: string, codexHome: string): Promise<string> {
  const { id } = await getDb()
    .insertInto('connections')
    .values({
      integration: 'codex',
      name: `Codex · ${account}`,
      roles: ['agent'],
      actor_profile: 'service_account',
      credential_kind: 'subscription',
      config: JSON.stringify({ account, codexHome }),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

beforeEach(async () => {
  at.log.length = 0;
  at.launched.length = 0;
  codexDir = mkdtempSync(join(tmpdir(), 'ronin-codex-accounts-'));
  process.env.CODEX_HOME = join(codexDir, 'default');
  mutable.codexCommand = fake;
  claude = (
    await getDb()
      .insertInto('connections')
      .values({
        integration: 'claude',
        name: 'Claude · northwind',
        roles: ['agent'],
        actor_profile: 'service_account',
        credential_kind: 'subscription',
        config: JSON.stringify({ account: 'northwind', claudeConfigDir: '/claude/northwind' }),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  await workspace('northwind', 'Northwind', [claude]);
});

afterEach(() => {
  forgetCodexLogins();
  mutable.codexCommand = saved.command;
  process.env.CODEX_HOME = saved.home;
});

afterAll(() => {
  if (saved.home === undefined) delete process.env.CODEX_HOME;
});

describe('Ajustes → a workspace → Codex (#1019)', () => {
  it('signs a new account in next to the default one and connects it to the workspace, as use-codex does', async () => {
    // Arrange
    const home = join(codexDir, 'northwind');
    mkdirSync(home);
    const idToken = jwt({ email: 'persona@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } });
    scriptCodex(home, { login: { stdout: PRINTED, waitMs: 100, auth: { tokens: { id_token: idToken } } } });

    // Act
    const shown = await startWorkspaceCodexLogin('ana-dev', 'northwind', { account: 'northwind' });
    await until(() => codexLoginState('northwind').step !== 'waiting');
    const { accounts } = await codexAccountsView();

    // Assert
    expect(shown).toMatchObject({ step: 'waiting', url: 'https://auth.openai.com/codex/device', code: 'K7QF-2M9XA' });
    expect(codexLoginState('northwind').step).toBe('done');
    expect(accounts).toEqual([
      expect.objectContaining({
        account: 'northwind',
        workspaces: ['northwind'],
        signedIn: true,
        email: 'persona@example.com',
        plan: 'ChatGPT Plus',
        quota: null,
      }),
    ]);
    const row = await getDb().selectFrom('connections').select('config').where('integration', '=', 'codex').executeTakeFirstOrThrow();
    expect(row.config).toEqual({ account: 'northwind', codexHome: home });
    expect(await agentsOf('northwind')).toContainEqual(expect.objectContaining({ integration: 'codex', account: 'northwind', default: true }));
    expect(at.log).toContainEqual({ what: 'Workspaces · northwind · Codex', from: 'sin cuenta', to: 'northwind, conectada' });
  });

  it('refuses a bad name, and a second account in a workspace that has one', async () => {
    // Arrange
    const other = await codexAccount('otra', join(codexDir, 'otra'));
    await workspaceAgent('ana-dev', 'northwind', { connection: other, on: true });

    // Act
    const bad = await startWorkspaceCodexLogin('ana-dev', 'northwind', { account: 'Con Espacios' }).catch((error: Error) => error.message);
    const second = await startWorkspaceCodexLogin('ana-dev', 'northwind', { account: 'equipo' }).catch((error: Error) => error.message);

    // Assert
    expect(bad).toBe('el nombre de la cuenta va en minúsculas, números y guiones');
    expect(second).toBe('Northwind ya tiene su cuenta de Codex (otra): quítala antes de conectar otra');
  });

  it("uses an account another workspace already signed in, and Quitar goes back to Claude, keeping the account's login", async () => {
    // Arrange
    const equipo = await codexAccount('equipo', join(codexDir, 'equipo'));
    await workspace('contoso', 'Contoso', [equipo]);

    // Act
    await useWorkspaceCodex('ana-dev', 'northwind', { account: 'equipo' });
    const connected = await agentsOf('northwind');
    const { accounts } = await removeWorkspaceCodex('ana-dev', 'northwind');

    // Assert
    expect(connected).toContainEqual(expect.objectContaining({ id: equipo, default: true }));
    expect(await agentsOf('northwind')).toEqual([expect.objectContaining({ id: claude, default: true })]);
    expect(accounts).toEqual([expect.objectContaining({ account: 'equipo', workspaces: ['contoso'] })]);
    expect(at.launched).toEqual([['domains/workspaces/agent-models-worker', { integration: 'codex', account: 'equipo', dir: join(codexDir, 'equipo') }]]);
  });

  it('measures the windows with Actualizar, and an account out of quota takes tasks again when codex says it has some', async () => {
    // Arrange
    await codexAccount('equipo', join(codexDir, 'equipo'));
    await recordCodexLimit('equipo', new Date(Date.now() + 3_600_000).toISOString());
    const out = (await codexAccountsView()).accounts[0]!.quota;
    const resets = new Date(Date.now() + 2 * 3_600_000).toISOString();
    at.read = async () => ({
      info: { email: null, plan: 'plus' },
      limits: { windows: [{ utilization: 0.03, minutes: 300, resetsAt: resets }], plan: 'plus' },
      models: { models: [{ value: 'gpt-9-luna', name: 'GPT-9-Luna', default: true, efforts: ['low'] }] },
    });

    // Act
    const { accounts } = await measureCodexAccount('ana-dev', 'equipo');

    // Assert
    expect(out).toMatchObject({ state: 'exhausted' });
    expect(accounts[0]).toMatchObject({
      plan: 'ChatGPT Plus',
      quota: { state: 'available', windows: [{ utilization: 0.03, minutes: 300, resetsAt: resets }] },
    });
    expect(accounts[0]!.quota!.measuredAt).toBeTruthy();
    expect((await agentModelsOf('codex', 'equipo'))?.models.map((m) => m.value)).toEqual(['gpt-9-luna']);
  });

  it('shows since when it lost its session, and a measurement that works brings it back', async () => {
    // Arrange
    await codexAccount('equipo', join(codexDir, 'equipo'));
    const lostAt = new Date('2026-12-14T10:00:00Z');
    await recordLoginLost('codex', 'equipo', 'Vuelve a iniciar sesión.', lostAt);
    const lost = (await codexAccountsView()).accounts[0]!;
    at.read = async () => ({ info: { email: null, plan: 'pro' }, limits: null, models: { error: 'sin lista' } });

    // Act
    const { accounts } = await measureCodexAccount('ana-dev', 'equipo');

    // Assert
    expect(lost).toMatchObject({ lostAt: lostAt.toISOString(), signedIn: false });
    expect(accounts[0]!.lostAt).toBeNull();
  });

  it('says so when the account has no login to measure with', async () => {
    // Arrange
    await codexAccount('equipo', join(codexDir, 'equipo'));
    const { CodexLoginMissingError } = await import('@platform/integrations/codex/home.js');
    at.read = async () => {
      throw new CodexLoginMissingError('sin login');
    };

    // Act
    const failed = await measureCodexAccount('ana-dev', 'equipo').catch((error: Error) => error.message);

    // Assert
    expect(failed).toBe('La cuenta de Codex equipo no tiene sesión: inicia sesión otra vez.');
  });
});
