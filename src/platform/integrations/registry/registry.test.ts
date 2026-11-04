import { afterEach, describe, expect, it } from 'vitest';
import { seal } from '@platform/crypto/sealed.js';
import type { RateLimitReading } from '@platform/github/rate-limit-headers.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { expectIntegrationError } from '@platform/integrations/contract-tests/common.js';
import { startGithubSimulator, type RunningSimulator } from '@platform/integrations/github/simulator/server.js';
import { CONNECTION_CREDENTIAL_PURPOSE, createConnectionRegistry, type ConnectionRegistry, type RegistryOptions } from './registry.js';
import type { ConnectionRow, ConnectionStore, Person, PersonTokens } from './store.js';

// The connection registry with its rows in memory and the simulated GitHub:
// how a row becomes an adapter (credential, actor, per-role config), what it
// says when it can't, what it keeps, and whose token a merge goes with.

const REPO = 'northwind/shoppingcart';
const SECRET = 'una-clave-de-prueba-de-32-caracteres-o-mas';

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

async function setup(rows: ConnectionRow[], opts: Partial<RegistryOptions> & { repos?: string[] } = {}): Promise<Setup> {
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

describe('the connection registry', () => {
  it('arma el rol de issues con el token de la variable, los repos y el actor de la fila', async () => {
    const s = await setup([rowOf({ config: { tokenEnv: 'RONIN_GITHUB_TOKEN', login: 'ronin-bot', issues: { repos: [REPO], webhooks: false } } })]);
    s.gh.sim.createIssue(REPO, { title: 'El total no suma' });

    const issues = await s.registry.resolve('1', 'issues');
    const page = await issues.changedSince(null);

    expect(issues.actor).toEqual({ profile: 'service_account', distinctActor: true, identity: { id: expect.any(String), login: 'ronin-bot' } });
    expect(issues.capabilities.webhooks).toBe(false);
    expect(page.items.map((w) => w.title)).toEqual(['El total no suma']);
    expect(s.gh.sim.requests.every((r) => r.login === 'ronin-bot')).toBe(true);
  });

  it('pregunta GET /user una vez por conexión y guarda cada rol', async () => {
    const s = await setup([rowOf()]);

    const issues = await s.registry.resolve('1', 'issues');
    const code = await s.registry.resolve('1', 'code');
    const again = await s.registry.resolve('1', 'issues');

    expect(again).toBe(issues);
    expect(code.actor.identity).toEqual(issues.actor.identity);
    expect(userCalls(s.gh)).toBe(1);
    expect(s.loads).toEqual(['1']);
  });

  it('con config.userId no llama a GitHub para saber quién es', async () => {
    const s = await setup([rowOf({ config: { tokenEnv: 'RONIN_GITHUB_TOKEN', login: 'ronin-bot', userId: 77 } })]);

    const code = await s.registry.resolve('1', 'code');

    expect(code.actor.identity).toEqual({ id: '77', login: 'ronin-bot' });
    expect(userCalls(s.gh)).toBe(0);
  });

  it('sin el token en el entorno dice unauthorized y nombra la variable, y no se queda con el error', async () => {
    const s = await setup([rowOf()]);
    const token = s.env.RONIN_GITHUB_TOKEN;
    delete s.env.RONIN_GITHUB_TOKEN;

    const error = await expectIntegrationError(s.registry.resolve('1', 'issues'), 'unauthorized');
    s.env.RONIN_GITHUB_TOKEN = token;
    const issues = await s.registry.resolve('1', 'issues');

    expect(error.message).toContain('RONIN_GITHUB_TOKEN');
    expect(issues.connectionId).toBe('1');
  });

  it('un token de otra cuenta que la de config.login dice unauthorized', async () => {
    const s = await setup([rowOf({ config: { tokenEnv: 'ANA_TOKEN', login: 'ronin-bot' } })]);
    s.env.ANA_TOKEN = s.tokens.get('ana');

    const error = await expectIntegrationError(s.registry.resolve('1', 'code'), 'unauthorized');

    expect(error.message).toContain('ana');
  });

  it('abre una credencial cifrada con su clave, y sin la clave dice unauthorized', async () => {
    const row = rowOf({ credential_sealed: seal('ghp_sellado', SECRET, CONNECTION_CREDENTIAL_PURPOSE), config: { login: 'ronin-sealed' } });
    const withKey = await setup([row], { credentialSecret: SECRET });
    withKey.gh.sim.addUser('ronin-sealed', { token: 'ghp_sellado' });
    const withoutKey = await setup([row]);

    const code = await withKey.registry.resolve('1', 'code');

    expect(code.actor.identity?.login).toBe('ronin-sealed');
    await expectIntegrationError(withoutKey.registry.resolve('1', 'code'), 'unauthorized');
  });

  it('dice lo que no sabe armar todavía', async () => {
    const s = await setup([
      rowOf({ id: '1', credential_kind: 'app' }),
      rowOf({ id: '2', integration: 'linear', roles: ['issues'] }),
      rowOf({ id: '3', roles: ['code'] }),
      rowOf({ id: '4', disabled_at: new Date('2026-11-01T00:00:00Z') }),
      rowOf({ id: '5', credential_kind: 'api_key' }),
    ]);

    await expectIntegrationError(s.registry.resolve('1', 'code'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('2', 'issues'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('3', 'issues'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('4', 'code'), 'unauthorized');
    await expectIntegrationError(s.registry.resolve('5', 'code'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('3', 'agent'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('3', 'notify'), 'unsupported');
    await expectIntegrationError(s.registry.resolve('99', 'code'), 'not_found');
    await expectIntegrationError(s.registry.resolve('no-es-un-id', 'code'), 'not_found');
  });

  it('sin repos en la config, los issues cubren los de los proyectos del workspace', async () => {
    const s = await setup([rowOf()], { repos: [REPO] });
    s.gh.sim.createIssue(REPO, { title: 'Falta el envío' });

    const issues = await s.registry.resolve('1', 'issues');

    expect((await issues.changedSince(null)).items.map((w) => w.title)).toEqual(['Falta el envío']);
  });

  it('refleja los estados con el mapeo de la conexión', async () => {
    const states = { ready: { labels: ['ronin', 'listo'], state: 'open' } };
    const s = await setup([rowOf({ config: { tokenEnv: 'RONIN_GITHUB_TOKEN', issues: { repos: [REPO], states } } })]);
    const item = s.gh.sim.createIssue(REPO, { title: 'Un pedido', labels: ['ronin'] });
    const issues = await s.registry.resolve('1', 'issues');

    await issues.reflectState({ connectionId: '1', kind: 'work', id: `${REPO}#${item.number}` }, 'ready');

    expect(s.gh.sim.item(REPO, item.number).labels).toEqual(['ronin', 'listo']);
  });

  it('una config de un rol que no se entiende dice invalid', async () => {
    const s = await setup([
      rowOf({ id: '1', config: { tokenEnv: 'RONIN_GITHUB_TOKEN', issues: { states: { ready: { labels: 'ronin' } } } } }),
      rowOf({ id: '2', config: { tokenEnv: 'RONIN_GITHUB_TOKEN', code: { mergeMethod: 'fast-forward' } } }),
    ]);

    await expectIntegrationError(s.registry.resolve('1', 'issues'), 'invalid');
    await expectIntegrationError(s.registry.resolve('2', 'code'), 'invalid');
  });

  it('lleva las capacidades de código de la conexión', async () => {
    const s = await setup([rowOf({ config: { tokenEnv: 'RONIN_GITHUB_TOKEN', code: { nativeAutoMerge: false } } })]);

    const code = await s.registry.resolve('1', 'code');

    expect(code.capabilities.nativeAutoMerge).toBe(false);
    expect(code.setAutoMerge).toBeUndefined();
  });

  it('pasa el límite de la API con el token de la conexión, no con el de una persona', async () => {
    const s = await setup([rowOf()]);
    const code = await s.registry.resolve('1', 'code');
    const ref = await openPull(s, code);

    await code.merge(ref, { id: '0', login: 'ana' });

    expect(s.readings.length).toBeGreaterThan(0);
    expect(new Set(s.readings.map((r) => r.token))).toEqual(new Set([s.tokens.get('ronin-bot')]));
  });

  describe('mergear como una persona', () => {
    it('va con el token de su sesión del tablero', async () => {
      const s = await setup([rowOf()]);
      const code = await s.registry.resolve('1', 'code');
      const ref = await openPull(s, code);

      await code.merge(ref, { id: '0', login: 'ana' });

      expect(s.gh.sim.pull(REPO, numberOf(ref)).pull.mergedBy?.login).toBe('ana');
    });

    it('sin sesión abierta dice unauthorized y pide entrar al tablero', async () => {
      const s = await setup([rowOf()]);
      s.people.set('beto', { userId: 'u-beto', login: 'beto' });
      const code = await s.registry.resolve('1', 'code');
      const ref = await openPull(s, code);

      const error = await expectIntegrationError(code.merge(ref, { id: '0', login: 'beto' }), 'unauthorized');

      expect(error.message).toContain('tablero');
      expect(s.gh.sim.requests.filter((r) => r.method === 'PUT')).toEqual([]);
    });

    it('sin cuenta enlazada dice unauthorized', async () => {
      const s = await setup([rowOf()]);
      const code = await s.registry.resolve('1', 'code');
      const ref = await openPull(s, code);

      await expectIntegrationError(code.merge(ref, { id: '0', login: 'nadie' }), 'unauthorized');
    });

    it('con el token del dev, el dev mergea con el de la conexión', async () => {
      const s = await setup([rowOf({ actor_profile: 'personal', config: { tokenEnv: 'DEV_TOKEN' } })]);
      s.env.DEV_TOKEN = s.tokens.get('beto');
      const code = await s.registry.resolve('1', 'code');
      const ref = await openPull(s, code);

      await code.merge(ref, code.actor.identity!);

      expect(s.gh.sim.pull(REPO, numberOf(ref)).pull.mergedBy?.login).toBe('beto');
    });
  });
});

const numberOf = (ref: ExternalRef) => Number(ref.id.split('#')[1]);

async function openPull(s: Setup, code: CodeIntegration): Promise<ExternalRef> {
  s.gh.sim.push(REPO, 'feature/a');

  return code.openChange({ project: { repo: REPO }, branch: 'feature/a', base: 'main', title: 'El total', body: '' });
}
