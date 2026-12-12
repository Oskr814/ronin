import { afterEach, describe, expect, it } from 'vitest';
import type { ActorProfile } from '@platform/db/schema.js';
import type { ExternalRef, IdentityRef } from '../contract/common.js';
import type { CodeCapabilities } from '../contract/code.js';
import { IntegrationError } from '../contract/errors.js';
import { expectIntegrationError, readAll } from '../contract-tests/common.js';
import { describeCodeContract, type CodeHarness } from '../contract-tests/code.js';
import { GithubClient } from './client.js';
import { GithubCode } from './code.js';
import { markerOf } from './shared.js';
import { startGithubSimulator, type RunningSimulator } from './simulator/server.js';
import type { GithubSimulator } from './simulator/state.js';

// The code contract against GithubCode and the simulated GitHub, with each
// actor profile and without native auto-merge; then what's GitHub's own:
// the comment marker, the cursor's boundary second, the race to open a PR,
// and merging with the person's token.

const REPO = 'northwind/shoppingcart';
const project = { repo: REPO };

const running: RunningSimulator[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((gh) => gh.stop()));
});

interface Setup {
  gh: RunningSimulator;
  sim: GithubSimulator;
  code: GithubCode;
  beto: IdentityRef;
  ana: IdentityRef;
  // A client with a person's token, to play them through the API.
  as: (login: string) => GithubClient;
}

interface SetupOptions {
  profile?: ActorProfile;
  capabilities?: Partial<CodeCapabilities>;
  pageSize?: number;
  client?: (token: string, gh: RunningSimulator) => GithubClient;
}

async function setup(opts: SetupOptions = {}): Promise<Setup> {
  const profile = opts.profile ?? 'app';
  const gh = await startGithubSimulator();
  running.push(gh);

  const { sim } = gh;
  const tokens = new Map<string, string>();
  const people = new Map<string, IdentityRef>();
  const addUser = (login: string, type: 'User' | 'Bot' = 'User') => {
    const { user, token } = sim.addUser(login, { type });
    const identity = { id: String(user.id), login };
    tokens.set(identity.id, token);
    people.set(login, identity);

    return { identity, token };
  };
  const clientOf = (token: string) => opts.client?.(token, gh) ?? new GithubClient({ token, baseUrl: gh.url, now: () => sim.clock.now() });

  const bot = profile === 'app' ? addUser('ronin[bot]', 'Bot') : profile === 'service_account' ? addUser('ronin-bot') : null;
  const beto = addUser('beto');
  const ana = addUser('ana');
  sim.addRepo(REPO);
  // Something to wait for, or GitHub refuses auto-merge ("clean status").
  sim.protect(REPO, 'main', { requiredApprovals: 1 });

  const common = {
    connectionId: 'conn-github',
    client: clientOf((bot ?? beto).token),
    profile,
    capabilities: opts.capabilities,
    pageSize: opts.pageSize ?? 2,
    now: () => sim.clock.now(),
    clientFor: async (as: IdentityRef) => {
      const token = tokens.get(as.id);
      if (!token) throw new IntegrationError('unauthorized', `no hay un token de ${as.login ?? as.id}`);

      return clientOf(token);
    },
  };
  // An app can't ask GET /user: its identity comes given.
  const code = profile === 'app' ? new GithubCode({ ...common, identity: bot!.identity }) : await GithubCode.connect(common);

  return { gh, sim, code, beto: beto.identity, ana: ana.identity, as: (login) => clientOf(tokens.get(people.get(login)!.id)!) };
}

const numberOf = (ref: ExternalRef) => Number(ref.id.split('#')[1]);

function harness(opts: SetupOptions = {}): () => Promise<CodeHarness> {
  return async () => {
    const { sim, code, beto } = await setup(opts);

    return {
      integration: code,
      project,
      base: 'main',
      person: beto,
      missingRef: { connectionId: code.connectionId, kind: 'change', id: `${REPO}#999` },
      world: {
        push: async (branch, files) => sim.push(REPO, branch, files),
        issue: async () => sim.createIssue(REPO, { title: 'Un issue', by: 'ana' }).number,
        failCheck: async (ref, name, log) => {
          const headSha = sim.pull(REPO, numberOf(ref)).pull.headSha;
          sim.addRun(REPO, { name: `CI ${name}`, headSha, event: 'pull_request', conclusion: 'failure', jobs: [{ name, log }] });
        },
        addRun: async (refName, run) =>
          void sim.addRun(REPO, { name: run.name, headSha: run.headSha, headBranch: refName, event: run.event, conclusion: run.state }),
        tag: async (name, branch) => void sim.tag(REPO, name, branch),
        approve: async (ref, by) => void sim.approve(REPO, numberOf(ref), by.login!),
        requestChanges: async (ref, by) => void sim.requestChanges(REPO, numberOf(ref), by.login!),
        requireApprovals: async (base, count) => sim.protect(REPO, base, { requiredApprovals: count }),
        commentCount: async (ref) => {
          const pull = sim.pull(REPO, numberOf(ref));

          return pull.comments.length + pull.pull.reviewComments.length;
        },
        changeCount: async (branch) => sim.pullsOf(REPO, branch).length,
        rateLimitNext: async () => sim.rateLimitNext(),
      },
    };
  };
}

describeCodeContract('GitHub simulado, con una app', harness());
describeCodeContract('GitHub simulado, con una cuenta de servicio', harness({ profile: 'service_account' }));
describeCodeContract('GitHub simulado, con el token del dev', harness({ profile: 'personal' }));
describeCodeContract('GitHub simulado, sin auto-merge propio', harness({ profile: 'service_account', capabilities: { nativeAutoMerge: false } }));

describe('GithubCode', () => {
  const openPull = async (s: Setup, branch: string) => {
    const sha = s.sim.push(REPO, branch, { 'src/a.ts': `${branch}\n`.repeat(3) });
    const ref = await s.code.openChange({ project, branch, base: 'main', title: `PR de ${branch}`, body: '' });

    return { ref, sha };
  };

  it('guarda la clave en un marcador oculto que la clave no puede romper', async () => {
    const s = await setup();
    const { ref } = await openPull(s, 'feature/a');
    const key = 'k --> <!-- -a\nb';

    const first = await s.code.comment(ref, 'Listo', key);
    const again = await s.code.comment(ref, 'Listo', key);
    const other = await s.code.comment(ref, 'Otro', 'k ');

    const bodies = s.sim.pull(REPO, numberOf(ref)).comments.map((c) => c.body);
    expect(again).toEqual(first);
    expect(other.id).not.toBe(first.id);
    expect(bodies).toEqual([`Listo\n\n${markerOf(key)}`, `Otro\n\n${markerOf('k ')}`]);
    expect(markerOf(key)).toMatch(/^<!-- ronin:key=[^-<>\s]+ -->$/);
  });

  it('comenta en una línea sobre el head actual, con su propio tipo de id', async () => {
    const s = await setup();
    const { ref } = await openPull(s, 'feature/a');
    const head = s.sim.push(REPO, 'feature/a');

    const onLine = await s.code.comment(ref, 'Acá', 'k-1', { path: 'src/a.ts', line: 3 });

    expect(onLine.id).toMatch(/^review-comment:\d+$/);
    expect(s.sim.pull(REPO, numberOf(ref)).pull.reviewComments).toEqual([
      expect.objectContaining({ path: 'src/a.ts', line: 3, side: 'RIGHT', commitId: head }),
    ]);
  });

  it('el cursor no pierde ni repite lo que comparte el segundo del borde', async () => {
    const s = await setup({ pageSize: 2 });
    const a = await openPull(s, 'feature/a');
    const b = await openPull(s, 'feature/b');
    const c = await openPull(s, 'feature/c');
    const first = await readAll((cur) => s.code.changedSince(project, cur), null);

    // Same second: only the digest tells that b changed.
    s.sim.push(REPO, 'feature/b');
    const second = await readAll((cur) => s.code.changedSince(project, cur), first.next);
    const third = await s.code.changedSince(project, second.next);

    expect(first.items.map((i) => i.ref.id)).toEqual([a.ref.id, b.ref.id, c.ref.id]);
    expect(second.items.map((i) => i.ref.id)).toEqual([b.ref.id]);
    expect(third).toMatchObject({ items: [], hasMore: false });
  });

  it('el cursor sigue cuando el tiempo avanza, y las issues solo lo mueven', async () => {
    const s = await setup();
    const a = await openPull(s, 'feature/a');
    const first = await readAll((cur) => s.code.changedSince(project, cur), null);
    s.sim.advance(5_000);
    s.sim.createIssue(REPO, { title: 'Una issue', by: 'ana' });
    s.sim.advance(5_000);
    s.sim.approve(REPO, numberOf(a.ref), 'ana');

    const second = await readAll((cur) => s.code.changedSince(project, cur), first.next);

    expect(second.items.map((i) => [i.ref.id, i.reviews.map((r) => r.state)])).toEqual([[a.ref.id, ['approved']]]);
    await expect(s.code.changedSince(project, second.next)).resolves.toMatchObject({ items: [], hasMore: false });
  });

  it('lee una página de N PRs con dos llamadas, no con N + 1', async () => {
    const s = await setup({ pageSize: 5 });
    for (const branch of ['feature/a', 'feature/b', 'feature/c', 'feature/d', 'feature/e']) await openPull(s, branch);
    const before = s.sim.requests.length;

    const page = await s.code.changedSince(project, null);

    const calls = s.sim.requests.slice(before).map((r) => r.operation ?? `${r.method} ${r.path.split('?')[0]}`);
    expect(page.items).toHaveLength(5);
    expect(calls).toEqual([`GET /repos/${REPO}/issues`, 'PullRequestsByNumber']);
  });

  it('lee varios PRs en una sola consulta, en el orden pedido, y dice not_found si falta uno', async () => {
    const s = await setup();
    const a = await openPull(s, 'feature/a');
    const b = await openPull(s, 'feature/b');
    s.sim.setCheck(REPO, 'feature/b', { name: 'test', conclusion: 'failure' });
    const before = s.sim.requests.length;

    const read = await s.code.getChanges([b.ref, a.ref]);

    expect(read.map((c) => [c.ref.id, c.checks.map((k) => k.state)])).toEqual([
      [b.ref.id, ['failure']],
      [a.ref.id, []],
    ]);
    expect(s.sim.requests.slice(before).map((r) => r.operation)).toEqual(['PullRequestsByNumber']);
    await expectIntegrationError(s.code.getChanges([a.ref, { ...a.ref, id: `${REPO}#999` }]), 'not_found');
  });

  it('da sin log el check que no corrió por falta de minutos de Actions', async () => {
    const s = await setup();
    const { ref, sha } = await openPull(s, 'feature/a');
    s.sim.addRun(REPO, { name: 'CI', headSha: sha, event: 'pull_request', conclusion: 'failure', jobs: [{ name: 'test', outOfMinutes: true }] });

    const failed = await s.code.ci!.failedChecks(ref);

    expect(failed).toEqual([expect.objectContaining({ name: 'test', log: '', outOfMinutes: true })]);
  });

  it('en el primer intento de la escritura comenta sin leer antes los comentarios', async () => {
    const s = await setup();
    const { ref } = await openPull(s, 'feature/a');
    const before = s.sim.requests.length;

    await s.code.comment(ref, 'Listo', 'k-1', undefined, { firstTry: true });
    await s.code.comment(ref, 'Acá', 'k-2', { path: 'src/a.ts', line: 3 }, { firstTry: true });

    const calls = s.sim.requests.slice(before).map((r) => `${r.method} ${r.path.split('?')[0]}`);
    const n = numberOf(ref);
    expect(calls).toEqual([`POST /repos/${REPO}/issues/${n}/comments`, `GET /repos/${REPO}/pulls/${n}`, `POST /repos/${REPO}/pulls/${n}/comments`]);
    await expect(s.code.comment(ref, 'Listo', 'k-1')).resolves.toMatchObject({ id: String(s.sim.pull(REPO, n).comments[0]!.id) });
  });

  it('un cursor que no es suyo dice invalid', async () => {
    const s = await setup();

    await expectIntegrationError(s.code.changedSince(project, 'no-es-un-cursor'), 'invalid');
  });

  it('si otro abre el PR entre la búsqueda y la escritura, devuelve ese', async () => {
    let racer: (() => void) | null = null;
    const s = await setup({
      client: (token, gh) =>
        new (class extends GithubClient {
          override async rest<T>(method: string, path: string, body?: unknown) {
            if (method === 'POST' && path.endsWith('/pulls')) racer?.();

            return super.rest<T>(method, path, body);
          }
        })({ token, baseUrl: gh.url }),
    });
    s.sim.push(REPO, 'feature/a');
    racer = () => void s.sim.createPull(REPO, s.sim.user('ana'), { title: 'De Ana', head: 'feature/a', base: 'main' });

    const ref = await s.code.openChange({ project, branch: 'feature/a', base: 'main', title: 'De ronin', body: '' });

    expect(s.sim.pullsOf(REPO, 'feature/a')).toHaveLength(1);
    expect((await s.code.getChange(ref)).title).toBe('De Ana');
  });

  it('mergea con el token de la persona, no con el de la conexión', async () => {
    const s = await setup({ profile: 'service_account' });
    const { ref } = await openPull(s, 'feature/a');
    s.sim.approve(REPO, numberOf(ref), 'ana');

    await s.code.merge(ref, s.beto);

    expect(s.sim.pull(REPO, numberOf(ref)).pull.mergedBy?.login).toBe('beto');
    expect(s.sim.requests.filter((r) => r.method === 'PUT').map((r) => r.login)).toEqual(['beto']);
  });

  it('no mergea como la cuenta de ronin, y ni siquiera lo intenta', async () => {
    const s = await setup({ profile: 'service_account' });
    const { ref } = await openPull(s, 'feature/a');
    s.sim.approve(REPO, numberOf(ref), 'ana');

    await expectIntegrationError(s.code.merge(ref, s.code.actor.identity!), 'forbidden');

    expect(s.sim.requests.filter((r) => r.method === 'PUT')).toEqual([]);
  });

  it('con el token del dev, el dev mergea con su propia cuenta', async () => {
    const s = await setup({ profile: 'personal' });
    const { ref } = await openPull(s, 'feature/a');
    s.sim.approve(REPO, numberOf(ref), 'ana');

    await s.code.merge(ref, s.code.actor.identity!);

    expect(s.sim.pull(REPO, numberOf(ref)).pull.mergedBy?.login).toBe('beto');
  });

  it('si el head se movió, dice conflict con el sha aprobado', async () => {
    const s = await setup();
    const { ref, sha } = await openPull(s, 'feature/a');
    s.sim.approve(REPO, numberOf(ref), 'ana');
    s.sim.push(REPO, 'feature/a');

    await expectIntegrationError(s.code.merge(ref, s.beto, { expectedHeadSha: sha }), 'conflict');

    expect(s.sim.pull(REPO, numberOf(ref)).pull.merged).toBe(false);
  });

  it('una persona sin token dice unauthorized', async () => {
    const s = await setup();
    const { ref } = await openPull(s, 'feature/a');

    await expectIntegrationError(s.code.merge(ref, { id: '424242', login: 'nadie' }), 'unauthorized');
  });

  it('prender el auto-merge cuando ya se puede mergear dice conflict', async () => {
    const s = await setup();
    const { ref } = await openPull(s, 'feature/a');
    s.sim.approve(REPO, numberOf(ref), 'ana');

    await expectIntegrationError(s.code.setAutoMerge!(ref, s.beto), 'conflict');
  });

  it('el auto-merge mergea a nombre de quien lo pidió', async () => {
    const s = await setup();
    const { ref } = await openPull(s, 'feature/a');
    await s.code.setAutoMerge!(ref, s.beto);

    s.sim.approve(REPO, numberOf(ref), 'ana');

    expect((await s.code.getChange(ref)).state).toBe('merged');
    expect(s.sim.pull(REPO, numberOf(ref)).pull.mergedBy?.login).toBe('beto');
  });

  it('lee los checks del head: estados y check runs', async () => {
    const s = await setup();
    const { ref } = await openPull(s, 'feature/a');
    s.sim.setCheck(REPO, 'feature/a', { name: 'ci', conclusion: 'failure', detailsUrl: 'https://ci.example.com/1' });
    s.sim.setCheck(REPO, 'feature/a', { name: 'lint', status: 'in_progress' });
    s.sim.setCheck(REPO, 'feature/a', { name: 'e2e', conclusion: 'skipped' });

    await s.code.setStatus(ref, { name: 'ronin/review', state: 'pending', description: 'x'.repeat(200), url: 'https://ronin.example.com/r/1' });

    const change = await s.code.getChange(ref);
    expect(change.checks).toEqual([
      { name: 'ci', state: 'failure', url: 'https://ci.example.com/1' },
      { name: 'lint', state: 'pending' },
      { name: 'e2e', state: 'skipped' },
      { name: 'ronin/review', state: 'pending', url: 'https://ronin.example.com/r/1' },
    ]);
    expect(s.sim.latestStatuses(s.sim.repo(REPO), change.headSha)[0]!.description).toHaveLength(140);
  });

  it('dice rate_limited con su resetAt también en REST', async () => {
    const s = await setup();
    s.sim.push(REPO, 'feature/a');
    const resetAt = s.sim.rateLimitNext();

    const error = await expectIntegrationError(s.code.openChange({ project, branch: 'feature/a', base: 'main', title: 'A', body: '' }), 'rate_limited');

    expect(error.resetAt?.getTime()).toBe(resetAt.getTime());
  });

  describe('runsCi', () => {
    it('says a repo runs CI by its workflows, and reads it once every 10 minutes', async () => {
      const s = await setup();
      s.sim.addRepo('northwind/docs', { workflows: [] });
      const asked = () => s.sim.requests.filter((r) => r.path.includes('/actions/workflows')).length;

      const withCi = await s.code.runsCi({ repo: REPO });
      const without = await s.code.runsCi({ repo: 'northwind/docs' });
      await s.code.runsCi({ repo: 'northwind/docs' });
      const reads = asked();
      s.sim.clock.advance(11 * 60_000);
      await s.code.runsCi({ repo: 'northwind/docs' });

      expect(withCi).toBe(true);
      expect(without).toBe(false);
      expect(reads).toBe(2);
      expect(asked()).toBe(3);
    });

    it("runs CI when it can't tell: better to wait for checks than to skip them", async () => {
      const s = await setup();

      const unknown = await s.code.runsCi({ repo: 'northwind/missing' });

      expect(unknown).toBe(true);
    });
  });

  describe('quota', () => {
    it('before any call, asks GET /rate_limit, which spends nothing', async () => {
      const s = await setup();

      const quota = await s.code.quota();
      const again = await s.code.quota();

      expect(quota).toEqual({ exhausted: false, used: 0, resetAt: null });
      expect(again).toEqual(quota);
      expect(s.sim.requests.filter((r) => r.path === '/rate_limit')).toHaveLength(1);
    });

    it("after calls, says the fuller limit's use from the last answers, without asking", async () => {
      const s = await setup();
      s.sim.push(REPO, 'feature/a');
      const ref = await s.code.openChange({ project, branch: 'feature/a', base: 'main', title: 'A', body: '' });
      await s.code.getChange(ref);
      const before = s.sim.requests.length;

      const quota = await s.code.quota();

      expect(quota.exhausted).toBe(false);
      expect(quota.used).toBeGreaterThan(0);
      expect(s.sim.requests.length).toBe(before);
    });

    it('is out until the reset, and back once it has passed', async () => {
      const s = await setup();
      s.sim.push(REPO, 'feature/a');
      const resetAt = s.sim.rateLimitNext();
      await expectIntegrationError(s.code.openChange({ project, branch: 'feature/a', base: 'main', title: 'A', body: '' }), 'rate_limited');

      const out = await s.code.quota();
      s.sim.clock.advance(resetAt.getTime() - s.sim.clock.now().getTime() + 1000);
      const back = await s.code.quota();

      expect(out).toEqual({ exhausted: true, used: 1, resetAt });
      expect(back.exhausted).toBe(false);
    });
  });

  it('un ref de otra conexión dice not_found sin llamar a GitHub', async () => {
    const s = await setup();
    const before = s.sim.requests.length;

    await expectIntegrationError(s.code.getChange({ connectionId: 'otra', kind: 'change', id: `${REPO}#1` }), 'not_found');

    expect(s.sim.requests.length).toBe(before);
  });
});
