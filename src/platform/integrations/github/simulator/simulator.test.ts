import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectIntegrationError } from '@platform/integrations/contract-tests/common.js';
import { repoWorkActivity } from '../activity.js';
import { GithubClient } from '../client.js';
import { GithubCode } from '../code.js';
import { GithubProjects } from '../projects.js';
import { repoOf } from '../shared.js';
import { startGithubSimulator, type RunningSimulator } from './server.js';

// The simulated GitHub, through the client: it keeps the state the API
// would, and answers with GitHub's shapes and statuses.

const REPO = 'northwind/shoppingcart';

interface Pull {
  number: number;
  node_id: string;
  state: string;
  draft: boolean;
  merged: boolean;
  mergeable_state: string;
  head: { ref: string; sha: string };
  base: { ref: string };
  user: { login: string };
  merged_by: { login: string } | null;
  auto_merge: { enabled_by: { login: string } } | null;
  updated_at: string;
}

interface Issue {
  number: number;
  state: string;
  state_reason: string | null;
  labels: { name: string }[];
  assignees: { login: string }[];
  updated_at: string;
  pull_request?: unknown;
}

let gh: RunningSimulator;
let ana: GithubClient;
let beto: GithubClient;

beforeEach(async () => {
  gh = await startGithubSimulator();
  ana = new GithubClient({ token: gh.sim.addUser('ana').token, baseUrl: gh.url });
  beto = new GithubClient({ token: gh.sim.addUser('beto').token, baseUrl: gh.url });
  gh.sim.addRepo(REPO);
});

afterEach(async () => {
  await gh.stop();
});

const open = async (branch: string, extra: { draft?: boolean } = {}) => {
  gh.sim.push(REPO, branch);

  return (await ana.rest<Pull>('POST', `/repos/${REPO}/pulls`, { title: `PR de ${branch}`, head: branch, base: 'main', body: 'Cuerpo', ...extra })).data;
};

const getPull = async (number: number) => (await ana.rest<Pull>('GET', `/repos/${REPO}/pulls/${number}`)).data;

const nodeOf = async (number: number) => (await getPull(number)).node_id;

describe('simulador de GitHub: pull requests', () => {
  it('abre un PR con la forma de GitHub', async () => {
    const sha = gh.sim.push(REPO, 'feature/a');

    const { status, data } = await ana.rest<Pull>('POST', `/repos/${REPO}/pulls`, { title: 'A', head: 'feature/a', base: 'main', draft: true });

    expect(status).toBe(201);
    expect(data).toMatchObject({
      number: 1,
      state: 'open',
      draft: true,
      merged: false,
      head: { ref: 'feature/a', sha },
      base: { ref: 'main' },
      user: { login: 'ana' },
    });
    expect(data.node_id).toBeTruthy();
  });

  it('lista por rama con head=owner:rama, y la lista no trae merged ni mergeable', async () => {
    await open('feature/a');
    await open('feature/b');

    const { data } = await ana.rest<Pull[]>('GET', `/repos/${REPO}/pulls?head=northwind:feature/b&state=all`);

    expect(data.map((p) => p.head.ref)).toEqual(['feature/b']);
    expect(data[0]).not.toHaveProperty('merged');
    expect(data[0]).not.toHaveProperty('mergeable');
  });

  it('un push mueve el head y el updated_at; los checks del commit viejo no pasan al nuevo', async () => {
    const pull = await open('feature/a');
    await ana.rest('POST', `/repos/${REPO}/statuses/${pull.head.sha}`, { state: 'success', context: 'ronin/review' });
    gh.sim.advance(5_000);

    const sha = gh.sim.push(REPO, 'feature/a');

    const after = await getPull(pull.number);
    const status = (await ana.rest<{ total_count: number }>('GET', `/repos/${REPO}/commits/${sha}/status`)).data;
    expect(after.head.sha).toBe(sha);
    expect(after.updated_at > pull.updated_at).toBe(true);
    expect(status.total_count).toBe(0);
  });

  it('editar con lo mismo no mueve updated_at; cambiar la base sí', async () => {
    const pull = await open('feature/a');
    gh.sim.push(REPO, 'release');
    gh.sim.advance(5_000);

    const same = (await ana.rest<Pull>('PATCH', `/repos/${REPO}/pulls/${pull.number}`, { title: 'PR de feature/a' })).data;
    const rebased = (await ana.rest<Pull>('PATCH', `/repos/${REPO}/pulls/${pull.number}`, { base: 'release' })).data;

    expect(same.updated_at).toBe(pull.updated_at);
    expect(rebased.base.ref).toBe('release');
    expect(rebased.updated_at > pull.updated_at).toBe(true);
  });

  it('una base que no existe es 422', async () => {
    const pull = await open('feature/a');

    await expectIntegrationError(ana.rest('PATCH', `/repos/${REPO}/pulls/${pull.number}`, { base: 'no-existe' }), 'invalid');
  });

  it('mergea como el dueño del token y mueve la base', async () => {
    const pull = await open('feature/a');
    const baseBefore = gh.sim.repo(REPO).branches.get('main');

    const { data } = await beto.rest<{ merged: boolean; sha: string }>('PUT', `/repos/${REPO}/pulls/${pull.number}/merge`, { sha: pull.head.sha });

    expect(data.merged).toBe(true);
    expect(gh.sim.repo(REPO).branches.get('main')).toBe(data.sha);
    expect(data.sha).not.toBe(baseBefore);
    expect(await getPull(pull.number)).toMatchObject({ state: 'closed', merged: true, merged_by: { login: 'beto' } });
  });

  it('al mergear en la rama principal cierra los issues que dice su descripción', async () => {
    const closes = (await ana.rest<Issue>('POST', `/repos/${REPO}/issues`, { title: 'Uno' })).data;
    const stays = (await ana.rest<Issue>('POST', `/repos/${REPO}/issues`, { title: 'Dos' })).data;
    gh.sim.push(REPO, 'feature/b');
    const pull = (
      await ana.rest<Pull>('POST', `/repos/${REPO}/pulls`, {
        title: 'B',
        head: 'feature/b',
        base: 'main',
        body: `Closes #${closes.number}, ve #${stays.number}`,
      })
    ).data;

    await beto.rest('PUT', `/repos/${REPO}/pulls/${pull.number}/merge`, {});

    expect((await ana.rest<Issue>('GET', `/repos/${REPO}/issues/${closes.number}`)).data).toMatchObject({ state: 'closed', state_reason: 'completed' });
    expect((await ana.rest<Issue>('GET', `/repos/${REPO}/issues/${stays.number}`)).data.state).toBe('open');
  });

  it('con reglas en la base, no mergea sin aprobación ni checks', async () => {
    gh.sim.protect(REPO, 'main', { requiredApprovals: 1, requiredChecks: ['ci'] });
    const pull = await open('feature/a');

    await expectIntegrationError(beto.rest('PUT', `/repos/${REPO}/pulls/${pull.number}/merge`, {}), 'conflict');
    gh.sim.approve(REPO, pull.number, 'beto');
    expect((await getPull(pull.number)).mergeable_state).toBe('blocked');
    gh.sim.setCheck(REPO, 'feature/a', { name: 'ci', conclusion: 'success' });

    expect((await getPull(pull.number)).mergeable_state).toBe('clean');
    expect((await beto.rest<{ merged: boolean }>('PUT', `/repos/${REPO}/pulls/${pull.number}/merge`, {})).data.merged).toBe(true);
  });

  it('el auto-merge espera lo que falta y mergea como quien lo prendió', async () => {
    gh.sim.protect(REPO, 'main', { requiredApprovals: 1 });
    const pull = await open('feature/a');
    const enable = 'mutation EnablePullRequestAutoMerge($pullRequestId: ID!, $mergeMethod: PullRequestMergeMethod) { x }';
    await beto.graphql(enable, { pullRequestId: await nodeOf(pull.number), mergeMethod: 'SQUASH' });
    expect((await getPull(pull.number)).auto_merge?.enabled_by.login).toBe('beto');

    gh.sim.approve(REPO, pull.number, 'ana');

    expect(await getPull(pull.number)).toMatchObject({ merged: true, merged_by: { login: 'beto' }, auto_merge: null });
  });

  it('apaga el auto-merge', async () => {
    gh.sim.protect(REPO, 'main', { requiredApprovals: 1 });
    const pull = await open('feature/a');
    const id = await nodeOf(pull.number);
    await ana.graphql('mutation EnablePullRequestAutoMerge($pullRequestId: ID!) { x }', { pullRequestId: id });

    await ana.graphql('mutation DisablePullRequestAutoMerge($pullRequestId: ID!) { x }', { pullRequestId: id });

    expect((await getPull(pull.number)).auto_merge).toBeNull();
  });

  it('pasa a borrador y vuelve a estar listo por GraphQL; PATCH no toca draft', async () => {
    const pull = await open('feature/a');
    const id = await nodeOf(pull.number);

    await ana.graphql('mutation ConvertPullRequestToDraft($pullRequestId: ID!) { x }', { pullRequestId: id });
    const draft = (await getPull(pull.number)).draft;
    await ana.rest('PATCH', `/repos/${REPO}/pulls/${pull.number}`, { draft: false });
    const stillDraft = (await getPull(pull.number)).draft;
    await ana.graphql('mutation MarkPullRequestReadyForReview($pullRequestId: ID!) { x }', { pullRequestId: id });

    expect([draft, stillDraft, (await getPull(pull.number)).draft]).toEqual([true, true, false]);
  });

  it('comenta en una línea de un commit del PR, y sin commit conocido es 422', async () => {
    const pull = await open('feature/a');

    const { data } = await ana.rest<{ path: string; line: number; commit_id: string }>('POST', `/repos/${REPO}/pulls/${pull.number}/comments`, {
      body: 'Acá',
      commit_id: pull.head.sha,
      path: 'src/a.ts',
      line: 3,
    });
    const wrong = ana.rest('POST', `/repos/${REPO}/pulls/${pull.number}/comments`, { body: 'Acá', commit_id: '0'.repeat(40), path: 'src/a.ts', line: 3 });

    expect(data).toMatchObject({ path: 'src/a.ts', line: 3, commit_id: pull.head.sha });
    await expectIntegrationError(wrong, 'invalid');
  });

  it('el estado combinado tiene el último de cada contexto, y los check runs vienen aparte', async () => {
    const pull = await open('feature/a');
    await ana.rest('POST', `/repos/${REPO}/statuses/${pull.head.sha}`, { state: 'pending', context: 'ronin/review' });
    await ana.rest('POST', `/repos/${REPO}/statuses/${pull.head.sha}`, { state: 'success', context: 'ronin/review' });
    gh.sim.setCheck(REPO, pull.head.sha, { name: 'ci', conclusion: 'failure' });

    const combined = (await ana.rest<{ state: string; statuses: { state: string }[] }>('GET', `/repos/${REPO}/commits/${pull.head.sha}/status`)).data;
    const runs = (await ana.rest<{ check_runs: { name: string; conclusion: string }[] }>('GET', `/repos/${REPO}/commits/feature/a/check-runs`)).data;

    expect(combined).toMatchObject({ state: 'success', statuses: [{ state: 'success' }] });
    expect(runs.check_runs).toEqual([expect.objectContaining({ name: 'ci', conclusion: 'failure' })]);
  });

  it('lista las reviews con su estado', async () => {
    const pull = await open('feature/a');
    gh.sim.requestChanges(REPO, pull.number, 'beto');
    gh.sim.approve(REPO, pull.number, 'beto');

    const { data } = await ana.rest<{ state: string; user: { login: string } }[]>('GET', `/repos/${REPO}/pulls/${pull.number}/reviews`);

    expect(data.map((r) => [r.user.login, r.state])).toEqual([
      ['beto', 'CHANGES_REQUESTED'],
      ['beto', 'APPROVED'],
    ]);
  });
});

describe('simulador de GitHub: issues', () => {
  it('lista issues y PRs juntos, con pull_request en los PRs, y since incluye el mismo segundo', async () => {
    gh.sim.createIssue(REPO, { title: 'Uno', by: 'ana' });
    gh.sim.advance(10_000);
    const since = gh.sim.now().toISOString();
    gh.sim.createIssue(REPO, { title: 'Dos', by: 'ana' });
    await open('feature/a');

    const { data } = await ana.rest<Issue[]>('GET', `/repos/${REPO}/issues?since=${since}&sort=updated&direction=asc`);

    expect(data.map((i) => [i.number, 'pull_request' in i])).toEqual([
      [2, false],
      [3, true],
    ]);
  });

  it('cierra como no planeado y reabre', async () => {
    const issue = gh.sim.createIssue(REPO, { title: 'Algo', by: 'ana' });

    const closed = (await ana.rest<Issue>('PATCH', `/repos/${REPO}/issues/${issue.number}`, { state: 'closed', state_reason: 'not_planned' })).data;
    const reopened = (await ana.rest<Issue>('PATCH', `/repos/${REPO}/issues/${issue.number}`, { state: 'open' })).data;

    expect([closed.state, closed.state_reason]).toEqual(['closed', 'not_planned']);
    expect([reopened.state, reopened.state_reason]).toEqual(['open', 'reopened']);
  });

  it('agrega y saca labels; sacar uno que no está es 404', async () => {
    const issue = gh.sim.createIssue(REPO, { title: 'Algo', by: 'ana', labels: ['ronin'] });

    await ana.rest('POST', `/repos/${REPO}/issues/${issue.number}/labels`, { labels: ['ronin:ready'] });
    await ana.rest('DELETE', `/repos/${REPO}/issues/${issue.number}/labels/ronin`);

    expect(gh.sim.item(REPO, issue.number).labels).toEqual(['ronin:ready']);
    await expectIntegrationError(ana.rest('DELETE', `/repos/${REPO}/issues/${issue.number}/labels/ronin`), 'not_found');
  });

  it('asigna y desasigna; un login que no se puede asignar se ignora, como en GitHub', async () => {
    const issue = gh.sim.createIssue(REPO, { title: 'Algo', by: 'ana' });

    const assigned = (await ana.rest<Issue>('POST', `/repos/${REPO}/issues/${issue.number}/assignees`, { assignees: ['beto', 'nadie'] })).data;
    const unassigned = (await ana.rest<Issue>('DELETE', `/repos/${REPO}/issues/${issue.number}/assignees`, { assignees: ['beto'] })).data;

    expect(assigned.assignees.map((u) => u.login)).toEqual(['beto']);
    expect(unassigned.assignees).toEqual([]);
  });

  it('comenta y lista los comentarios por página', async () => {
    const issue = gh.sim.createIssue(REPO, { title: 'Algo', by: 'ana' });
    for (const body of ['a', 'b', 'c']) await beto.rest('POST', `/repos/${REPO}/issues/${issue.number}/comments`, { body });

    const comments = await ana.paginate<{ body: string; user: { login: string } }>(`/repos/${REPO}/issues/${issue.number}/comments?per_page=2`);

    expect(comments.map((c) => [c.user.login, c.body])).toEqual([
      ['beto', 'a'],
      ['beto', 'b'],
      ['beto', 'c'],
    ]);
  });
});

describe('simulador de GitHub: GraphQL', () => {
  const issuesQuery = 'query IssuesChangedSince($owner: String!, $name: String!, $since: DateTime, $first: Int, $after: String) { x }';

  interface IssuesPage {
    repository: { issues: { nodes: { number: number; title: string }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } };
  }

  it('lee los issues cambiados desde una fecha, sin PRs, del más viejo al más nuevo y por páginas', async () => {
    const a = gh.sim.createIssue(REPO, { title: 'A', by: 'ana' });
    gh.sim.createIssue(REPO, { title: 'B', by: 'ana' });
    await open('feature/a');
    gh.sim.advance(1_000);
    gh.sim.edit(a, { title: 'A, corregido' });

    const first = await ana.graphql<IssuesPage>(issuesQuery, { owner: 'northwind', name: 'shoppingcart', first: 1 });
    const rest = await ana.graphql<IssuesPage>(issuesQuery, {
      owner: 'northwind',
      name: 'shoppingcart',
      first: 5,
      after: first.repository.issues.pageInfo.endCursor,
    });
    const since = await ana.graphql<IssuesPage>(issuesQuery, { owner: 'northwind', name: 'shoppingcart', since: gh.sim.now().toISOString() });

    expect(first.repository.issues.pageInfo.hasNextPage).toBe(true);
    expect([...first.repository.issues.nodes, ...rest.repository.issues.nodes].map((i) => i.title)).toEqual(['B', 'A, corregido']);
    expect(rest.repository.issues.pageInfo.hasNextPage).toBe(false);
    expect(since.repository.issues.nodes.map((i) => i.title)).toEqual(['A, corregido']);
  });

  it('lee los PRs por updatedAt, con el head, los checks y las reviews', async () => {
    const a = await open('feature/a');
    gh.sim.advance(1_000);
    await open('feature/b');
    gh.sim.setCheck(REPO, 'feature/a', { name: 'ci', conclusion: 'success' });
    gh.sim.advance(1_000);
    gh.sim.approve(REPO, a.number, 'beto');

    const data = await ana.graphql<{
      repository: {
        pullRequests: { nodes: { number: number; headRefOid: string; latestReviews: { nodes: { state: string }[] }; commits: { nodes: unknown[] } }[] };
      };
    }>('query PullRequestsByUpdated($owner: String!, $name: String!) { x }', { owner: 'northwind', name: 'shoppingcart' });

    const [newest] = data.repository.pullRequests.nodes;
    expect(data.repository.pullRequests.nodes.map((p) => p.number)).toEqual([1, 2]);
    expect(newest!.headRefOid).toBe(a.head.sha);
    expect(newest!.latestReviews.nodes).toEqual([expect.objectContaining({ state: 'APPROVED' })]);
    expect(newest!.commits.nodes).toEqual([
      {
        commit: {
          oid: a.head.sha,
          statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [expect.objectContaining({ __typename: 'CheckRun', name: 'ci' })] } },
        },
      },
    ]);
  });

  it('una operación que no conoce es un error, no una respuesta vacía', async () => {
    const error = await expectIntegrationError(ana.graphql('query Otra { x }'), 'invalid');

    expect(error.message).toContain('Otra');
  });
});

describe('simulador de GitHub: el mundo', () => {
  it('anota cada pedido con quién lo hizo', async () => {
    await ana.rest('GET', '/user');
    await beto.graphql('query Viewer { viewer { login } }');

    expect(gh.sim.requests).toEqual([
      { method: 'GET', path: '/user', login: 'ana' },
      { method: 'POST', path: '/graphql', login: 'beto', operation: 'Viewer' },
    ]);
  });

  it('una falla con match espera al pedido que coincide', async () => {
    gh.sim.failNext({ kind: 'status', status: 500 }, { method: 'POST', path: /\/comments$/ });
    const issue = gh.sim.createIssue(REPO, { title: 'Algo', by: 'ana' });

    await ana.rest('GET', `/repos/${REPO}/issues/${issue.number}`);
    const commenting = ana.rest('POST', `/repos/${REPO}/issues/${issue.number}/comments`, { body: 'Hola' });

    await expectIntegrationError(commenting, 'transient');
    expect(gh.sim.item(REPO, issue.number).comments).toEqual([]);
  });

  it('merge a mano y cierre de PRs desde el mundo', async () => {
    const a = await open('feature/a');

    gh.sim.mergeByHand(REPO, a.number, 'beto');

    expect(await getPull(a.number)).toMatchObject({ state: 'closed', merged: true, merged_by: { login: 'beto' } });
    expect(gh.sim.pullsOf(REPO, 'feature/a')).toHaveLength(1);
  });
});

// What the dashboard reads besides the code battery (code-change.sim.test.ts):
// the branches to start from, Métricas and projects.
describe('simulador de GitHub: lo demás que lee el tablero', () => {
  const code = () =>
    new GithubCode({ connectionId: 'conn', client: ana, profile: 'personal', identity: { id: '1', login: 'ana' }, clientFor: async () => ana });

  it('lista las ramas con su pull request abierto, y filtra por nombre', async () => {
    const a = await open('feature/a');
    gh.sim.push(REPO, 'arreglo/b');

    const all = await code().listBranches({ repo: REPO });
    const some = await code().listBranches({ repo: REPO }, { query: 'feature' });
    const quick = await code().listBranches({ repo: REPO }, { query: 'feature/a', quick: true });

    expect(all.map((b) => [b.name, b.change?.number ?? null]).sort()).toEqual([
      ['arreglo/b', null],
      ['feature/a', a.number],
      ['main', null],
    ]);
    expect(some.map((b) => b.name)).toEqual(['feature/a']);
    expect(quick.map((b) => [b.name, b.change?.number])).toEqual([['feature/a', a.number]]);
  });

  it('da la actividad de los pull requests y de los issues, con sus reviews', async () => {
    const a = await open('feature/a');
    gh.sim.createIssue(REPO, { title: 'Una issue', by: 'beto' });
    gh.sim.approve(REPO, a.number, 'beto');

    const changes = await code().activity({ repo: REPO }, null, { since: new Date(0) });
    const work = await repoWorkActivity(ana, repoOf(REPO), null, { since: new Date(0) });

    expect(changes.items.map((c) => [c.key, c.reviews.map((r) => [r.author?.login, r.state])])).toEqual([[`${REPO}#${a.number}`, [['beto', 'APPROVED']]]]);
    expect(work.items.map((w) => w.title)).toEqual(['Una issue']);
  });

  it('sin sub-issues ni milestones, un issue no agrupa nada', async () => {
    const issue = gh.sim.createIssue(REPO, { title: 'Una issue', by: 'ana' });
    const projects = new GithubProjects({ connectionId: 'conn', client: ana, repos: [repoOf(REPO)], toWork: () => ({}) as never });
    const ref = { connectionId: 'conn', kind: 'work', id: `${REPO}#${issue.number}` };

    const of = await projects.of(ref);
    const found = await projects.search(`#${issue.number}`);
    const byName = await projects.search('Versión 2');

    expect([of, found, byName]).toEqual([null, [], []]);
  });
});
