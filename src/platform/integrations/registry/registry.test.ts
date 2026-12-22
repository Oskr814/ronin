import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { seal } from '@platform/crypto/sealed.js';
import type { RateLimitReading } from '@platform/integrations/github/rate-limit-headers.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { expectIntegrationError } from '@platform/integrations/contract-tests/common.js';
import { ClaudeAgent } from '@platform/integrations/claude/agent.js';
import { CodexAgent } from '@platform/integrations/codex/agent.js';
import { LinearSimulator } from '@platform/integrations/linear/simulator.js';
import { startGithubSimulator, type RunningSimulator } from '@platform/integrations/github/simulator/server.js';
import { InstallationTokens } from '@platform/integrations/github/app.js';
import { CONNECTION_CREDENTIAL_PURPOSE, createConnectionRegistry, type ConnectionRegistry, type RegistryOptions } from './registry.js';
import type { ConnectionRow, ConnectionStore, Person, PersonTokens } from './store.js';

// The connection registry with its rows in memory and the simulated GitHub:
// how a row becomes an adapter (credential, actor, per-role config), what it
// says when it can't, what it keeps, and whose token a merge goes with.

const REPO = 'northwind/shoppingcart';
const SECRET = 'una-clave-de-prueba-de-32-caracteres-o-mas';
const sealed = (key: string) => seal(key, SECRET, CONNECTION_CREDENTIAL_PURPOSE);

const running: RunningSimulator[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((gh) => gh.stop()));
});

function rowOf(patch: Partial<ConnectionRow> = {}): ConnectionRow {
  return {
    id: '1',
    integration: 'github',
    name: 'GitHub',
    roles: ['issues', 'code'],
    actor_profile: 'service_account',
    credential_kind: 'token',
    credential_sealed: null,
    config: { tokenEnv: 'RONIN_GITHUB_TOKEN', login: 'ronin-bot' },
    disabled_at: null,
    ...patch,
  };
}

interface Setup {
  gh: RunningSimulator;
  registry: ConnectionRegistry;
  env: Record<string, string | undefined>;
  tokens: Map<string, string>;
  people: Map<string, Person>;
  readings: { token: string; reading: RateLimitReading }[];
  loads: string[];
}

async function setup(rows: ConnectionRow[], opts: Partial<RegistryOptions> & { repos?: string[]; teams?: string[] } = {}): Promise<Setup> {
  const gh = await startGithubSimulator();
  running.push(gh);

  const tokens = new Map<string, string>();
  for (const login of ['ronin-bot', 'ana', 'beto']) tokens.set(login, gh.sim.addUser(login).token);
  gh.sim.addRepo(REPO);

  const env: Record<string, string | undefined> = { RONIN_GITHUB_TOKEN: tokens.get('ronin-bot') };
  const people = new Map<string, Person>();
  const sessions = new Map<string, string>();
  const readings: Setup['readings'] = [];
  const loads: string[] = [];

  const store: ConnectionStore = {
    async connection(id) {
      loads.push(id);

      return rows.find((r) => r.id === id) ?? null;
    },
    repos: async () => opts.repos ?? [],
    person: async (_integration, _site, as) => people.get(as.login ?? '') ?? null,
    linearTeams: async () => opts.teams ?? [],
    jiraProjects: async () => [],
  };
  const personTokens: PersonTokens = { tokenOf: async (person) => sessions.get(person.userId) ?? null };
  people.set('ana', { userId: 'u-ana', login: 'ana' });
  sessions.set('u-ana', tokens.get('ana')!);

  const registry = createConnectionRegistry({
    store,
    personTokens,
    env,
    githubUrl: gh.url,
    onRateLimit: (token, reading) => void readings.push({ token, reading }),
    ...opts,
  });

  return { gh, registry, env, tokens, people, readings, loads };
}

const userCalls = (gh: RunningSimulator) => gh.sim.requests.filter((r) => r.path === '/user').length;

describe('a Linear connection (#501, B6c)', () => {
  const linearRow = (patch: Partial<ConnectionRow> = {}) =>
    rowOf({
      id: '7',
      integration: 'linear',
      name: 'Linear',
      roles: ['issues'],
      actor_profile: null,
      credential_kind: 'api_key',
      credential_sealed: 'sealed',
      config: {},
      ...patch,
    });

  it("builds Linear's issues for the team of its workspaces, with the connection's key, writing as the key's person", async () => {
    const linear = new LinearSimulator();
    const team = linear.addTeam('ENG');
    const { id } = linear.createIssue(team, { title: 'El total' });
    const keys: string[] = [];
    const s = await setup([linearRow({ credential_sealed: sealed('lin_api_juguete') })], {
      teams: [team],
      credentialSecret: SECRET,
      linearTransport: (key) => (keys.push(key), linear.transport),
    });

    const issues = await s.registry.resolve('7', 'issues');
    const work = await issues.get({ connectionId: '7', kind: 'work', id });

    expect(keys).toEqual(['lin_api_juguete']);
    expect(issues.actor.profile).toBe('personal');
    expect(work).toMatchObject({ key: 'ENG-1', title: 'El total', status: 'open' });
  });

  it('says what is missing: a team, one team only, the key, and no other role', async () => {
    const none = await setup([linearRow({ credential_sealed: sealed('k') })], { credentialSecret: SECRET });
    const two = await setup([linearRow({ credential_sealed: sealed('k') })], { credentialSecret: SECRET, teams: ['a', 'b'] });
    const keyless = await setup([linearRow({ credential_sealed: null })], { teams: ['a'] });

    await expect(none.registry.resolve('7', 'issues')).rejects.toThrow(/ningún workspace eligió un equipo/);
    await expect(two.registry.resolve('7', 'issues')).rejects.toThrow(/equipos distintos/);
    await expect(keyless.registry.resolve('7', 'issues')).rejects.toThrow(/falta la key de Linear/);
    await expect(two.registry.resolve('7', 'code')).rejects.toThrow(/no tiene el rol code/);
  });
});

describe('the connection registry', () => {
  it('forgets only the connections whose credential changed, was taken away or was disabled', async () => {
    const rows = ['1', '2', '3', '4'].map((id) => rowOf({ id, credential_sealed: sealed('ghp_viejo'), config: { userId: '9', login: 'ronin-bot' } }));
    const s = await setup(rows, { credentialSecret: SECRET });
    const before = await Promise.all(rows.map((row) => s.registry.resolve(row.id, 'code')));
    rows[1] = { ...rows[1], credential_sealed: sealed('ghp_nuevo') };
    rows[2] = { ...rows[2], credential_sealed: null };
    rows[3] = { ...rows[3], disabled_at: new Date() };

    const changed = await s.registry.forgetChanged();

    expect(changed).toEqual(['2', '3', '4']);
    expect(await s.registry.resolve('1', 'code')).toBe(before[0]);
    expect(await s.registry.resolve('2', 'code')).not.toBe(before[1]);
    await expect(s.registry.resolve('3', 'code')).rejects.toThrow(/falta config.tokenEnv/);
    await expect(s.registry.resolve('4', 'code')).rejects.toThrow(/está desactivada/);
  });

  it("builds the issues role with the variable's token, the repos and the row's actor", async () => {
    const s = await setup([rowOf({ config: { tokenEnv: 'RONIN_GITHUB_TOKEN', login: 'ronin-bot', issues: { repos: [REPO], webhooks: false } } })]);
    s.gh.sim.createIssue(REPO, { title: 'El total no suma' });

    const issues = await s.registry.resolve('1', 'issues');
    const page = await issues.changedSince(null);

    expect(issues.actor).toEqual({ profile: 'service_account', distinctActor: true, identity: { id: expect.any(String), login: 'ronin-bot' } });
    expect(issues.capabilities.webhooks).toBe(false);
    expect(page.items.map((w) => w.title)).toEqual(['El total no suma']);
    expect(s.gh.sim.requests.every((r) => r.login === 'ronin-bot')).toBe(true);
  });

  it('asks GET /user once per connection and caches each role', async () => {
    const s = await setup([rowOf()]);

    const issues = await s.registry.resolve('1', 'issues');
    const code = await s.registry.resolve('1', 'code');
    const again = await s.registry.resolve('1', 'issues');

    expect(again).toBe(issues);
    expect(code.actor.identity).toEqual(issues.actor.identity);
    expect(userCalls(s.gh)).toBe(1);
    expect(s.loads).toEqual(['1']);
  });

  it('with config.userId, does not call GitHub to learn who it is', async () => {
    const s = await setup([rowOf({ config: { tokenEnv: 'RONIN_GITHUB_TOKEN', login: 'ronin-bot', userId: 77 } })]);

    const code = await s.registry.resolve('1', 'code');

    expect(code.actor.identity).toEqual({ id: '77', login: 'ronin-bot' });
    expect(userCalls(s.gh)).toBe(0);
  });

  it('without the token in the environment, is unauthorized naming the variable, and does not cache the error', async () => {
    const s = await setup([rowOf()]);
    const token = s.env.RONIN_GITHUB_TOKEN;
    delete s.env.RONIN_GITHUB_TOKEN;

    const error = await expectIntegrationError(s.registry.resolve('1', 'issues'), 'unauthorized');
    s.env.RONIN_GITHUB_TOKEN = token;
    const issues = await s.registry.resolve('1', 'issues');

    expect(error.message).toContain('RONIN_GITHUB_TOKEN');
    expect(issues.connectionId).toBe('1');
  });

  it('a token of an account other than config.login is unauthorized', async () => {
    const s = await setup([rowOf({ config: { tokenEnv: 'ANA_TOKEN', login: 'ronin-bot' } })]);
    s.env.ANA_TOKEN = s.tokens.get('ana');

    const error = await expectIntegrationError(s.registry.resolve('1', 'code'), 'unauthorized');

    expect(error.message).toContain('ana');
  });

  it('opens an encrypted credential with its key, and without the key is unauthorized', async () => {
    const row = rowOf({ credential_sealed: seal('ghp_sellado', SECRET, CONNECTION_CREDENTIAL_PURPOSE), config: { login: 'ronin-sealed' } });
    const withKey = await setup([row], { credentialSecret: SECRET });
    withKey.gh.sim.addUser('ronin-sealed', { token: 'ghp_sellado' });
    const withoutKey = await setup([row]);

    const code = await withKey.registry.resolve('1', 'code');

    expect(code.actor.identity?.login).toBe('ronin-sealed');
    await expectIntegrationError(withoutKey.registry.resolve('1', 'code'), 'unauthorized');
  });

  it('says what it cannot build yet', async () => {
    const s = await setup([
      rowOf({ id: '1', credential_kind: 'app', actor_profile: 'app' }),
      rowOf({ id: '2', integration: 'gitlab', roles: ['issues'] }),
      rowOf({ id: '3', roles: ['code'] }),
      rowOf({ id: '4', disabled_at: new Date('2026-11-01T00:00:00Z') }),
      rowOf({ id: '5', credential_kind: 'api_key' }),
    ]);

    await expectIntegrationError(s.registry.resolve('1', 'code'), 'invalid');
    await expectIntegrationError(s.registry.resolve('2', 'issues'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('3', 'issues'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('4', 'code'), 'unauthorized');
    await expectIntegrationError(s.registry.resolve('5', 'code'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('3', 'agent'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('3', 'notify'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('99', 'code'), 'not_found');
    await expectIntegrationError(s.registry.resolve('no-es-un-id', 'code'), 'not_found');
  });

  it("without repos in the config, issues cover the workspace projects' repos", async () => {
    const s = await setup([rowOf()], { repos: [REPO] });
    s.gh.sim.createIssue(REPO, { title: 'Falta el envío' });

    const issues = await s.registry.resolve('1', 'issues');

    expect((await issues.changedSince(null)).items.map((w) => w.title)).toEqual(['Falta el envío']);
  });

  it('a role config it cannot parse is invalid', async () => {
    const s = await setup([rowOf({ id: '2', config: { tokenEnv: 'RONIN_GITHUB_TOKEN', code: { mergeMethod: 'fast-forward' } } })]);

    await expectIntegrationError(s.registry.resolve('2', 'code'), 'invalid');
  });

  it("carries the connection's code capabilities", async () => {
    const s = await setup([rowOf({ config: { tokenEnv: 'RONIN_GITHUB_TOKEN', code: { nativeAutoMerge: false } } })]);

    const code = await s.registry.resolve('1', 'code');

    expect(code.capabilities.nativeAutoMerge).toBe(false);
    expect(code.setAutoMerge).toBeUndefined();
  });

  it("reports the API limit with the connection's token, not a person's", async () => {
    const s = await setup([rowOf()]);
    const code = await s.registry.resolve('1', 'code');
    const ref = await openPull(s, code);

    await code.merge(ref, { id: '0', login: 'ana' });

    expect(s.readings.length).toBeGreaterThan(0);
    expect(new Set(s.readings.map((r) => r.token))).toEqual(new Set([s.tokens.get('ronin-bot')]));
  });

  describe('merging as a person', () => {
    it('uses the token of their dashboard session', async () => {
      const s = await setup([rowOf()]);
      const code = await s.registry.resolve('1', 'code');
      const ref = await openPull(s, code);

      await code.merge(ref, { id: '0', login: 'ana' });

      expect(s.gh.sim.pull(REPO, numberOf(ref)).pull.mergedBy?.login).toBe('ana');
    });

    it('without a connected account, is unauthorized and asks to connect it', async () => {
      const s = await setup([rowOf()]);
      s.people.set('beto', { userId: 'u-beto', login: 'beto' });
      const code = await s.registry.resolve('1', 'code');
      const ref = await openPull(s, code);

      const error = await expectIntegrationError(code.merge(ref, { id: '0', login: 'beto' }), 'unauthorized');

      expect(error.message).toContain('Mis cuentas');
      expect(s.gh.sim.requests.filter((r) => r.method === 'PUT')).toEqual([]);
    });

    it('without a linked account, is unauthorized', async () => {
      const s = await setup([rowOf()]);
      const code = await s.registry.resolve('1', 'code');
      const ref = await openPull(s, code);

      await expectIntegrationError(code.merge(ref, { id: '0', login: 'nadie' }), 'unauthorized');
    });

    it("with the dev token, the dev merges with the connection's", async () => {
      const s = await setup([rowOf({ actor_profile: 'personal', config: { tokenEnv: 'DEV_TOKEN' } })]);
      s.env.DEV_TOKEN = s.tokens.get('beto');
      const code = await s.registry.resolve('1', 'code');
      const ref = await openPull(s, code);

      await code.merge(ref, code.actor.identity!);

      expect(s.gh.sim.pull(REPO, numberOf(ref)).pull.mergedBy?.login).toBe('beto');
    });
  });
});

describe('a GitHub App connection (#610)', () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const appRow = (app: Record<string, unknown>) =>
    rowOf({
      credential_kind: 'app',
      actor_profile: 'app',
      credential_sealed: sealed(JSON.stringify({ privateKey, webhookSecret: 'whs' })),
      config: { app: { appId: '123', slug: 'ronin-tienda', installationId: '456', ...app } },
    });

  it("works with the installation's token, minted again before it runs out, as the App's bot", async () => {
    let now = Date.parse('2026-11-18T12:00:00Z');
    let minted = 0;
    let bot = '';
    const installations = new InstallationTokens({
      now: () => now,
      fetch: async (url) => {
        minted += 1;
        expect(url).toMatch(/\/app\/installations\/456\/access_tokens$/);
        return { status: 201, text: async () => JSON.stringify({ token: bot, expires_at: new Date(now + 60 * 60_000).toISOString() }) };
      },
    });
    const s = await setup([appRow({})], { credentialSecret: SECRET, installations });
    bot = s.gh.sim.addUser('ronin-tienda[bot]', { type: 'Bot' }).token;

    const code = await s.registry.resolve('1', 'code');
    await code.getChange({ connectionId: '1', kind: 'change', id: `${REPO}#1` }).catch(() => {});
    now += 50 * 60_000;
    await code.getChange({ connectionId: '1', kind: 'change', id: `${REPO}#1` }).catch(() => {});

    expect(code.actor).toMatchObject({ profile: 'app', identity: { login: 'ronin-tienda[bot]' } });
    expect(code.actor.identity?.id).toBe(String(s.gh.sim.user('ronin-tienda[bot]').id));
    expect(minted).toBe(2);
    expect(userCalls(s.gh)).toBe(0);
    expect(s.gh.sim.requests.filter((r) => r.path.startsWith('/repos/')).every((r) => r.login === 'ronin-tienda[bot]')).toBe(true);
  });

  it("with the bot's id in the row, doesn't ask GitHub who it is", async () => {
    const installations = new InstallationTokens({
      fetch: async () => ({ status: 201, text: async () => '{"token":"x","expires_at":"2099-01-01T00:00:00Z"}' }),
    });
    const s = await setup([appRow({ botId: '789' })], { credentialSecret: SECRET, installations });

    const code = await s.registry.resolve('1', 'code');

    expect(code.actor.identity).toEqual({ id: '789', login: 'ronin-tienda[bot]' });
    expect(s.gh.sim.requests).toEqual([]);
  });

  it('without its secrets, or without the key to open them, is unauthorized', async () => {
    const s = await setup([
      { ...appRow({}), credential_sealed: null },
      { ...appRow({}), id: '2' },
    ]);

    await expectIntegrationError(s.registry.resolve('1', 'code'), 'unauthorized');
    await expectIntegrationError(s.registry.resolve('2', 'code'), 'unauthorized');
  });
});

describe('Claude connections', () => {
  function claudeRow(patch: Partial<ConnectionRow> = {}): ConnectionRow {
    return rowOf({
      id: '7',
      integration: 'claude',
      name: 'Claude · default',
      roles: ['agent'],
      actor_profile: null,
      credential_kind: 'subscription',
      config: { account: 'default', claudeConfigDir: '' },
      ...patch,
    });
  }

  it('builds a ClaudeAgent for the account, as a service account, without calling GitHub', async () => {
    const s = await setup([claudeRow()]);

    const agent = await s.registry.resolve('7', 'agent');
    const again = await s.registry.resolve('7', 'agent');

    expect(agent).toBeInstanceOf(ClaudeAgent);
    expect(again).toBe(agent);
    expect(agent.connectionId).toBe('7');
    expect(agent.actor).toEqual({ profile: 'service_account', distinctActor: true, identity: { id: 'default', login: 'default' } });
    expect(s.gh.sim.requests).toHaveLength(0);
  });

  it("a dev's own account goes as the dev", async () => {
    const s = await setup([claudeRow({ actor_profile: 'personal', config: { account: 'ana', claudeConfigDir: '/home/ana/.claude' } })]);

    const agent = await s.registry.resolve('7', 'agent');

    expect(agent.actor).toMatchObject({ profile: 'personal', distinctActor: false, identity: { id: 'ana' } });
  });

  it('says what it cannot build: another role, an API key, no account', async () => {
    const s = await setup([
      claudeRow({ id: '7', roles: ['agent', 'issues'] }),
      claudeRow({ id: '8', credential_kind: 'api_key' }),
      claudeRow({ id: '9', config: { claudeConfigDir: '' } }),
    ]);

    await expectIntegrationError(s.registry.resolve('7', 'issues'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('7', 'code'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('8', 'agent'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('9', 'agent'), 'invalid');
  });
});

describe('Codex connections (#921)', () => {
  function codexRow(patch: Partial<ConnectionRow> = {}): ConnectionRow {
    return rowOf({
      id: '11',
      integration: 'codex',
      name: 'Codex · equipo',
      roles: ['agent'],
      actor_profile: null,
      credential_kind: 'subscription',
      config: { account: 'equipo', codexHome: '/codex/equipo', models: { opus: 'gpt-inventado' } },
      ...patch,
    });
  }

  it('builds a CodexAgent for the account, as a service account, without calling GitHub', async () => {
    // Arrange
    const s = await setup([codexRow()]);

    // Act
    const agent = await s.registry.resolve('11', 'agent');

    // Assert
    expect(agent).toBeInstanceOf(CodexAgent);
    expect(agent.kind).toBe('codex');
    expect(agent.actor).toEqual({ profile: 'service_account', distinctActor: true, identity: { id: 'equipo', login: 'equipo' } });
    expect(s.gh.sim.requests).toHaveLength(0);
  });

  it("hands the agent the account's models, read when a run asks (#1048)", async () => {
    // Arrange
    const asked: string[] = [];
    const listed = [{ value: 'gpt-inventado-mini', name: 'Inventado mini', efforts: [] }];
    const s = await setup([codexRow()], {
      agentModels: async (integration, account) => (asked.push(`${integration}:${account}`), listed),
    });

    // Act
    const agent = await s.registry.resolve('11', 'agent');
    const before = [...asked];
    const sizes = await (agent as unknown as { sizes: () => Promise<unknown> }).sizes();

    // Assert
    expect(before).toEqual([]);
    expect(asked).toEqual(['codex:equipo']);
    expect(sizes).toEqual({ large: 'gpt-inventado', medium: 'gpt-inventado-mini', small: 'gpt-inventado-mini' });
  });

  it('says what it cannot build: another role, an API key, no account', async () => {
    // Arrange
    const s = await setup([
      codexRow({ id: '11', roles: ['agent', 'issues'] }),
      codexRow({ id: '12', credential_kind: 'api_key' }),
      codexRow({ id: '13', config: {} }),
    ]);

    // Act and assert
    await expectIntegrationError(s.registry.resolve('11', 'issues'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('12', 'agent'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('13', 'agent'), 'invalid');
  });
});

const numberOf = (ref: ExternalRef) => Number(ref.id.split('#')[1]);

async function openPull(s: Setup, code: CodeIntegration): Promise<ExternalRef> {
  s.gh.sim.push(REPO, 'feature/a');

  return code.openChange({ project: { repo: REPO }, branch: 'feature/a', base: 'main', title: 'El total', body: '' });
}
