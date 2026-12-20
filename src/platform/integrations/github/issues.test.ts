import { afterEach, describe, expect, it } from 'vitest';
import type { ActorProfile, WorkState } from '@platform/db/schema.js';
import type { ExternalRef, IdentityRef } from '../contract/common.js';
import { expectIntegrationError, readAll } from '../contract-tests/common.js';
import { describeIssuesContract } from '../contract-tests/issues.js';
import { describeIssuesPersonContract, type IssuesPersonHarness } from '../contract-tests/issues-person.js';
import { parseSlices } from './checklist.js';
import { GithubClient } from './client.js';
import { GithubIssues, type GithubIssuesOptions } from './issues.js';
import { markerOf } from './shared.js';
import { startGithubSimulator, type RunningSimulator } from './simulator/server.js';
import type { GithubSimulator } from './simulator/state.js';

// The issues contract against GithubIssues and the simulated GitHub, with
// each actor profile; then what's GitHub's own: pull requests left out of
// the reads, several repos, the cursor's boundary second, a state
// reflected only by closing, and assigning by login.

const REPO = 'northwind/shoppingcart';
const OTHER = 'contoso/contoso';

const running: RunningSimulator[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((gh) => gh.stop()));
});

interface Setup {
  sim: GithubSimulator;
  issues: GithubIssues;
  beto: IdentityRef;
  ana: IdentityRef;
  // A person opens an issue in GitHub.
  open: (title: string, extra?: { repo?: string; labels?: string[]; assignees?: string[] }) => ExternalRef;
  // The write requests the adapter sent from now on.
  writes: () => () => string[];
  // What's left of the limit after each answer, as the client heard it.
  remaining: number[];
}

interface SetupOptions extends Partial<Pick<GithubIssuesOptions, 'repos' | 'writable' | 'pageSize' | 'webhooks'>> {
  profile?: ActorProfile;
  // Without people's tokens: what a person writes goes with the connection's.
  noPeople?: boolean;
}

async function setup(opts: SetupOptions = {}): Promise<Setup> {
  const profile = opts.profile ?? 'app';
  const repos = opts.repos ?? [REPO];
  const gh = await startGithubSimulator();
  running.push(gh);

  const { sim } = gh;
  const addUser = (login: string, type: 'User' | 'Bot' = 'User') => {
    const { user, token } = sim.addUser(login, { type });

    return { identity: { id: String(user.id), login }, token };
  };
  const bot = profile === 'app' ? addUser('ronin[bot]', 'Bot') : profile === 'service_account' ? addUser('ronin-bot') : null;
  const beto = addUser('beto');
  const ana = addUser('ana');
  for (const repo of new Set([...repos, REPO, OTHER])) sim.addRepo(repo);

  const remaining: number[] = [];
  const tokens = new Map([beto, ana, ...(bot ? [bot] : [])].map((u) => [u.identity.id, u.token]));
  const clientFor = async (as: IdentityRef) => new GithubClient({ token: tokens.get(as.id)!, baseUrl: gh.url, now: () => sim.clock.now() });
  const common = {
    connectionId: 'conn-github',
    client: new GithubClient({
      token: (bot ?? beto).token,
      baseUrl: gh.url,
      now: () => sim.clock.now(),
      onRateLimit: (r) => void remaining.push(r.remaining ?? -1),
    }),
    profile,
    repos,
    writable: opts.writable,
    webhooks: opts.webhooks,
    pageSize: opts.pageSize ?? 2,
    ...(opts.noPeople ? {} : { clientFor }),
  };
  // An app can't ask GET /user: its identity comes given.
  const issues = profile === 'app' ? new GithubIssues({ ...common, identity: bot!.identity }) : await GithubIssues.connect(common);

  return {
    sim,
    issues,
    remaining,
    beto: beto.identity,
    ana: ana.identity,
    open: (title, extra = {}) => {
      const repo = extra.repo ?? REPO;
      const item = sim.createIssue(repo, { title, by: 'ana', labels: extra.labels, assignees: extra.assignees });

      return { connectionId: issues.connectionId, kind: 'work', id: `${repo}#${item.number}` };
    },
    writes: () => {
      const from = sim.requests.length;

      return () => sim.requests.slice(from).flatMap((r) => (r.method === 'GET' ? [] : [`${r.method} ${r.path}`]));
    },
  };
}

const numberOf = (ref: ExternalRef) => Number(ref.id.split('#')[1]);

function harness(opts: SetupOptions = {}): () => Promise<IssuesPersonHarness> {
  return async () => {
    const { sim, issues, beto, open } = await setup(opts);
    const login = issues.actor.identity?.login;

    return {
      integration: issues,
      person: beto,
      authors: {
        work: async (ref) => String(sim.item(REPO, numberOf(ref)).user.id),
        comment: async (ref, comment) => String(sim.item(REPO, numberOf(ref)).comments.find((c) => String(c.id) === comment.id)?.user.id ?? ''),
      },
      missingRef: { connectionId: issues.connectionId, kind: 'work', id: `${REPO}#999` },
      project: { repo: REPO },
      world: {
        createWork: async (input) => {
          const ref = open(input.title);
          sim.edit(sim.item(REPO, numberOf(ref)), { body: input.body });

          return ref;
        },
        editWork: async (ref, patch) => sim.edit(sim.item(REPO, numberOf(ref)), patch),
        ...(issues.actor.profile !== 'app' && login
          ? { assignToConnection: async (ref: ExternalRef) => sim.setAssignees(sim.item(REPO, numberOf(ref)), [login]) }
          : {}),
        closeWork: async (ref) => sim.close(sim.item(REPO, numberOf(ref)), 'completed'),
        commentCount: async (ref) => sim.item(REPO, numberOf(ref)).comments.length,
        commentAsPerson: async (ref, body) => {
          sim.comment(sim.item(REPO, numberOf(ref)), sim.user('ana'), body);
          return 'ana';
        },
        tasks: async (ref) =>
          parseSlices(sim.item(REPO, numberOf(ref)).body).map((s) => ({
            position: s.index + 1,
            title: s.title,
            state: s.checked ? 'merged' : 'pending',
            change: s.prNumber === null ? null : `${REPO}#${s.prNumber}`,
          })),
        subWorks: async (ref) => {
          const parent = sim.item(REPO, numberOf(ref));
          const children = parent.subIssues.map((n) => issueRef(issues.connectionId, n));

          return Promise.all(children.map((c) => issues.get(c)));
        },
        rateLimitNext: async () => sim.rateLimitNext(),
      },
    };
  };
}

const issueRef = (connectionId: string, number: number): ExternalRef => ({ connectionId, kind: 'work', id: `${REPO}#${number}` });

describeIssuesContract('GitHub simulado, con una app', harness());
describeIssuesContract('GitHub simulado, con una cuenta de servicio', harness({ profile: 'service_account' }));
describeIssuesContract('GitHub simulado, con el token del dev', harness({ profile: 'personal' }));

describeIssuesPersonContract('GitHub simulado, con una app', harness());
describeIssuesPersonContract('GitHub simulado, con el token del dev', harness({ profile: 'personal' }));
describeIssuesPersonContract('GitHub simulado, sin los tokens de las personas', harness({ noPeople: true }));

describe('GithubIssues', () => {
  const labelsOf = (s: Setup, ref: ExternalRef) => [...s.sim.item(REPO, numberOf(ref)).labels].sort();

  it('shows tasks as a checklist, or as sub-issues with their detail; no custom states or proposals; webhooks are configurable', async () => {
    const on = await setup();
    const off = await setup({ webhooks: false });

    expect(on.issues.capabilities).toEqual({
      tasks: 'checklist',
      subWorks: true,
      customStates: false,
      transitions: false,
      webhooks: true,
      proposals: false,
      planning: false,
      personWrites: true,
    });
    expect(off.issues.capabilities.webhooks).toBe(false);
  });

  it('lists every issue of the repo, with or without ronin, and its assignee', async () => {
    const s = await setup();
    const plain = s.open('Sin label', { assignees: ['beto', 'ana'] });
    const labeled = s.open('Con label', { labels: ['ronin'] });

    const read = await readAll((c) => s.issues.changedSince(c), null);

    expect(read.items.map((w) => w.key)).toEqual([plain.id, labeled.id]);
    expect(read.items[0]).toMatchObject({ stateName: 'open', assignee: s.beto, url: `https://github.com/${plain.id.replace('#', '/issues/')}` });
  });

  it('searches by number in each repo or in the one named, and by text, without PRs', async () => {
    const s = await setup({ repos: [REPO, OTHER] });
    const here = s.open('Exportar pedidos');
    const there = s.open('Exportar cupones', { repo: OTHER });
    s.sim.push(REPO, 'feature/a');
    const pr = s.sim.createPull(REPO, s.sim.user('ana'), { title: 'Exportar en un PR', head: 'feature/a', base: 'main' });

    const byNumber = await s.issues.search(`#${numberOf(here)}`);
    const named = await s.issues.search(`${OTHER}#${numberOf(there)}`);
    const ofPr = await s.issues.search(String(pr.number));
    const byText = await s.issues.search('exportar');
    const inProject = await s.issues.search('exportar', { project: { repo: OTHER } });

    expect(byNumber.map((w) => w.key)).toContain(here.id);
    expect(named.map((w) => w.key)).toEqual([there.id]);
    expect(ofPr.map((w) => w.key)).not.toContain(`${REPO}#${pr.number}`);
    expect(byText.map((w) => w.key).sort()).toEqual([here.id, there.id].sort());
    expect(inProject.map((w) => w.key)).toEqual([there.id]);
  });

  it('lists nothing assigned to an app, which GitHub never assigns', async () => {
    const s = await setup();
    s.open('De beto', { assignees: ['beto'] });
    const before = s.sim.requests.length;

    expect(await s.issues.assigned()).toEqual([]);
    expect(s.sim.requests.length).toBe(before);
  });

  it('leaves PRs out, but they still advance the cursor', async () => {
    const s = await setup();
    const issue = s.open('Un issue');
    s.sim.push(REPO, 'feature/a');
    s.sim.advance(5_000);
    const pr = s.sim.createPull(REPO, s.sim.user('ana'), { title: 'Un PR', head: 'feature/a', base: 'main' });
    const prAt = pr.updatedAt.toISOString().replace('.000', '');

    const first = await readAll((c) => s.issues.changedSince(c), null);
    const before = s.sim.requests.length;
    const again = await s.issues.changedSince(first.next);

    expect(first.items.map((w) => w.key)).toEqual([issue.id]);
    expect(again).toMatchObject({ items: [], hasMore: false });
    expect(decodeURIComponent(s.sim.requests[before]!.path)).toContain(`since=${prAt}`);
  });

  it('a PR is not a work: not_found', async () => {
    const s = await setup();
    s.sim.push(REPO, 'feature/a');
    const pr = s.sim.createPull(REPO, s.sim.user('ana'), { title: 'Un PR', head: 'feature/a', base: 'main' });
    const ref: ExternalRef = { connectionId: s.issues.connectionId, kind: 'work', id: `${REPO}#${pr.number}` };

    await expectIntegrationError(s.issues.get(ref), 'not_found');
    await expectIntegrationError(s.issues.comment(ref, 'Hola', 'k-1'), 'not_found');

    expect(pr.comments).toEqual([]);
  });

  it('with several repos, each one resumes where it left off', async () => {
    const s = await setup({ repos: [REPO, OTHER] });
    const a = s.open('En la tienda');
    const b = s.open('En contoso', { repo: OTHER });
    const first = await readAll((c) => s.issues.changedSince(c), null);
    s.sim.advance(5_000);
    s.sim.edit(s.sim.item(OTHER, numberOf(b)), { title: 'En contoso, corregido' });

    const second = await readAll((c) => s.issues.changedSince(c), first.next);

    expect(first.items.map((w) => w.key)).toEqual([a.id, b.id]);
    expect(second.items.map((w) => [w.key, w.title])).toEqual([[b.id, 'En contoso, corregido']]);
    await expect(s.issues.changedSince(second.next)).resolves.toMatchObject({ items: [], hasMore: false });
  });

  it('an issue of a repo the connection does not cover is not_found without calling GitHub', async () => {
    const s = await setup();
    const elsewhere = s.open('Afuera', { repo: OTHER });
    const before = s.sim.requests.length;

    await expectIntegrationError(s.issues.get({ ...elsewhere, id: `${OTHER}#${numberOf(elsewhere)}` }), 'not_found');
    await expectIntegrationError(s.issues.get({ ...elsewhere, connectionId: 'otra', id: `${REPO}#1` }), 'not_found');

    expect(s.sim.requests.length).toBe(before);
  });

  it('the cursor neither loses nor repeats what shares the edge second', async () => {
    const s = await setup({ pageSize: 2 });
    const a = s.open('A');
    const b = s.open('B');
    const c = s.open('C');
    const first = await readAll((cur) => s.issues.changedSince(cur), null);

    // Same second: only the digest tells that b changed.
    s.sim.edit(s.sim.item(REPO, numberOf(b)), { title: 'B, corregido' });
    const second = await readAll((cur) => s.issues.changedSince(cur), first.next);
    const third = await s.issues.changedSince(second.next);

    expect(first.items.map((w) => w.key)).toEqual([a.id, b.id, c.id]);
    expect(second.items.map((w) => w.title)).toEqual(['B, corregido']);
    expect(third).toMatchObject({ items: [], hasMore: false });
  });

  it('a cursor that is not its own is invalid', async () => {
    const s = await setup();

    await expectIntegrationError(s.issues.changedSince('no-es-un-cursor'), 'invalid');
  });

  describe('reflectState', () => {
    // From an issue in progress, with labels a person or an older ronin put.
    const cases: [WorkState, string, string | null][] = [
      ['new', 'open', null],
      ['ready', 'open', null],
      ['in_progress', 'open', null],
      ['in_review', 'open', null],
      ['done', 'closed', 'completed'],
      ['discarded', 'closed', 'not_planned'],
    ];

    it.each(cases)('%s → %s, %s, without touching its labels', async (state, status, reason) => {
      const s = await setup();
      const ref = s.open('Mover', { labels: ['ronin', 'ronin:in-progress', 'bug'] });

      await s.issues.reflectState(ref, { state, blocked: false });

      const item = s.sim.item(REPO, numberOf(ref));
      expect(labelsOf(s, ref)).toEqual(['bug', 'ronin', 'ronin:in-progress']);
      expect([item.state, item.state === 'closed' ? item.stateReason : null]).toEqual([status, reason]);
    });

    it('closes with one write, and an open state never reopens it', async () => {
      const s = await setup();
      const ref = s.open('Cerrar');
      const path = `/repos/${REPO}/issues/${numberOf(ref)}`;
      const writes = s.writes();

      await s.issues.reflectState(ref, { state: 'done', blocked: false });
      for (const state of ['new', 'ready', 'in_progress', 'in_review'] as const) await s.issues.reflectState(ref, { state, blocked: false });

      expect(writes()).toEqual([`PATCH ${path}`]);
      expect(s.sim.item(REPO, numberOf(ref))).toMatchObject({ state: 'closed', stateReason: 'completed' });
    });

    it('closed as done and discarded later, changes the reason', async () => {
      const s = await setup();
      const ref = s.open('Cambiar de idea');
      await s.issues.reflectState(ref, { state: 'done', blocked: false });

      await s.issues.reflectState(ref, { state: 'discarded', blocked: false });

      expect(await s.issues.get(ref)).toMatchObject({ status: 'closed', closedReason: 'not_planned' });
    });

    it('when nothing changes, only reads', async () => {
      const s = await setup();
      const ref = s.open('Quieto');
      const writes = s.writes();

      await s.issues.reflectState(ref, { state: 'ready', blocked: false });
      await s.issues.reflectState(ref, { state: 'done', blocked: false });
      const afterDone = writes().length;
      await s.issues.reflectState(ref, { state: 'done', blocked: false });

      expect(writes()).toHaveLength(afterDone);
    });
  });

  it("doesn't show a block, nor read one from ronin:blocked (#970)", async () => {
    const s = await setup();
    const ref = s.open('Trabar', { labels: ['ronin', 'ronin:blocked', 'ronin:stack-prs'] });
    const writes = s.writes();

    await s.issues.reflectState(ref, { state: 'in_progress', blocked: true });
    const work = await s.issues.get(ref);

    expect(writes()).toEqual([]);
    expect(work.blocked).toBeUndefined();
    expect(work).not.toHaveProperty('stacked');
    expect(labelsOf(s, ref)).toEqual(['ronin', 'ronin:blocked', 'ronin:stack-prs']);
  });

  describe('assign', () => {
    it('replaces the assignees with the person', async () => {
      const s = await setup();
      const ref = s.open('Asignar', { assignees: ['ana', 'beto'] });

      await s.issues.assign(ref, s.beto);

      expect(s.sim.item(REPO, numberOf(ref)).assignees.map((u) => u.login)).toEqual(['beto']);
    });

    it('when already assigned, does not write', async () => {
      const s = await setup();
      const ref = s.open('Quieto', { assignees: ['beto'] });
      const unassigned = s.open('Sin nadie');
      const writes = s.writes();

      await s.issues.assign(ref, s.beto);
      await s.issues.assign(unassigned, null);

      expect(writes()).toEqual([]);
    });

    it('with null, leaves it unassigned', async () => {
      const s = await setup();
      const ref = s.open('Soltar', { assignees: ['ana', 'beto'] });

      await s.issues.assign(ref, null);

      expect(await s.issues.get(ref)).toMatchObject({ assignee: null });
    });

    it('without a login is invalid, without writing', async () => {
      const s = await setup();
      const ref = s.open('Sin login');
      const writes = s.writes();

      await expectIntegrationError(s.issues.assign(ref, { id: s.beto.id }), 'invalid');

      expect(writes()).toEqual([]);
    });

    // A repo whose issues are another tracker's (a workspace on Linear): its GitHub issues are still written to.
    it('assigns an issue of a repo whose code it is, without reading that repo as its own', async () => {
      const s = await setup({ repos: [OTHER], writable: [REPO] });
      const ref = s.open('En un workspace de Linear');

      await s.issues.assign(ref, s.beto);
      const open = await s.issues.openWorks();

      expect(s.sim.item(REPO, numberOf(ref)).assignees.map((u) => u.login)).toEqual(['beto']);
      expect(open.map((w) => w.key)).not.toContain(ref.id);
    });

    it('someone GitHub cannot assign is invalid', async () => {
      const s = await setup();
      const ref = s.open('Nadie');

      await expectIntegrationError(s.issues.assign(ref, { id: '424242', login: 'nadie' }), 'invalid');
    });
  });

  describe('reflectTasks', () => {
    const tasks = [
      { position: 1, title: 'La tabla', state: 'merged' as const, change: `${REPO}#12` },
      { position: 2, title: 'La pantalla', state: 'in_review' as const, change: `${OTHER}#7` },
      { position: 3, title: 'El correo', state: 'pending' as const, change: null },
    ];

    it("writes the checklist in place of the template's, and leaves the rest of the description alone", async () => {
      const s = await setup();
      const ref = s.open('Con plantilla');
      s.sim.edit(s.sim.item(REPO, numberOf(ref)), {
        body: '## Spec\n\n- [a](x)\n\n## Partes\n\n- [ ] Parte 1: {{slice_1_title}} — PR: _pending_\n- [ ] Parte 2: {{slice_2_title}} — PR: _pending_\n\n## Blocker\n\n_(nada)_',
      });

      await s.issues.reflectTasks(ref, tasks);

      expect(s.sim.item(REPO, numberOf(ref)).body).toBe(
        [
          '## Spec\n\n- [a](x)\n\n## Partes\n',
          '- [x] Parte 1: La tabla — PR: #12',
          `- [ ] Parte 2: La pantalla — PR: ${OTHER}#7`,
          '- [ ] Parte 3: El correo — PR: _pending_',
          '\n## Blocker\n\n_(nada)_',
        ].join('\n'),
      );
    });

    it("adds a section at the end of a person's description, and writes nothing when it's already there", async () => {
      const s = await setup();
      const ref = s.open('Pedido de una persona');
      s.sim.edit(s.sim.item(REPO, numberOf(ref)), { body: 'El reporte en CSV.\n' });
      await s.issues.reflectTasks(ref, tasks.slice(1));
      const writes = s.writes();

      await s.issues.reflectTasks(ref, tasks.slice(1));

      expect(s.sim.item(REPO, numberOf(ref)).body).toBe(
        `El reporte en CSV.\n\n## Partes\n\n- [ ] Parte 2: La pantalla — PR: ${OTHER}#7\n- [ ] Parte 3: El correo — PR: _pending_\n`,
      );
      expect(writes()).toEqual([]);
    });

    it('goes under an empty Partes heading', async () => {
      const s = await setup();
      const ref = s.open('Sin partes todavía');
      s.sim.edit(s.sim.item(REPO, numberOf(ref)), { body: '## Spec\n\n- [a](x)\n\n## Partes\n\n<!-- el plan -->' });

      await s.issues.reflectTasks(ref, [tasks[0]!, tasks[2]!]);

      expect(s.sim.item(REPO, numberOf(ref)).body).toBe(
        '## Spec\n\n- [a](x)\n\n## Partes\n\n- [x] Parte 1: La tabla — PR: #12\n- [ ] Parte 3: El correo — PR: _pending_\n\n<!-- el plan -->',
      );
    });

    it('takes over the checklist and the heading of an issue from before «Partes» without repeating them (#1208)', async () => {
      // Arrange
      const s = await setup();
      const planned = s.open('Con la lista de antes');
      const empty = s.open('Con la sección vacía de antes');
      s.sim.edit(s.sim.item(REPO, numberOf(planned)), {
        body: 'El reporte.\n\n## Slices\n\n- [ ] Slice 1: La tabla — PR: #12\n- [ ] Slice 3: El correo — PR: _pending_\n\n## Notas\n\nSin apuro.',
      });
      s.sim.edit(s.sim.item(REPO, numberOf(empty)), { body: '## Slices\n\n<!-- el plan -->' });

      // Act
      await s.issues.reflectTasks(planned, [tasks[0]!, tasks[2]!]);
      await s.issues.reflectTasks(empty, [tasks[0]!, tasks[2]!]);

      // Assert
      const list = '## Partes\n\n- [x] Parte 1: La tabla — PR: #12\n- [ ] Parte 3: El correo — PR: _pending_\n\n';
      expect(s.sim.item(REPO, numberOf(planned)).body).toBe(`El reporte.\n\n${list}## Notas\n\nSin apuro.`);
      expect(s.sim.item(REPO, numberOf(empty)).body).toBe(`${list}<!-- el plan -->`);
    });

    it("leaves a single slice's description alone, and follows the line it already had", async () => {
      const s = await setup();
      const fresh = s.open('Asignado directamente');
      s.sim.edit(s.sim.item(REPO, numberOf(fresh)), { body: 'El reporte en CSV.\n' });
      const old = s.open('De antes');
      s.sim.edit(s.sim.item(REPO, numberOf(old)), { body: 'El reporte en CSV.\n\n## Slices\n\n- [ ] Slice 1: La tabla — PR: _pending_\n' });

      await s.issues.reflectTasks(fresh, tasks.slice(0, 1));
      await s.issues.reflectTasks(old, tasks.slice(0, 1));

      expect(s.sim.item(REPO, numberOf(fresh)).body).toBe('El reporte en CSV.\n');
      expect(s.sim.item(REPO, numberOf(old)).body).toBe('El reporte en CSV.\n\n## Partes\n\n- [x] Parte 1: La tabla — PR: #12\n');
    });
  });

  it('a read with nothing new is a 304, which spends nothing of the limit', async () => {
    const s = await setup({ repos: [REPO, OTHER] });
    s.open('Uno');
    s.open('Dos', { repo: OTHER });
    const first = await readAll((c) => s.issues.changedSince(c), null);
    const settled = await s.issues.changedSince(first.next);
    const before = s.sim.requests.length;
    const left = s.remaining.at(-1);

    const again = await s.issues.changedSince(settled.next);

    expect(again).toEqual({ items: [], next: settled.next, hasMore: false });
    expect(s.sim.requests.length - before).toBe(2);
    expect(s.remaining.at(-1)).toBe(left);
  });

  it('after a 304, what changed comes in the next read', async () => {
    const s = await setup();
    const ref = s.open('Uno');
    const first = await readAll((c) => s.issues.changedSince(c), null);
    const settled = await s.issues.changedSince(first.next);
    await s.issues.changedSince(settled.next);
    s.sim.edit(s.sim.item(REPO, numberOf(ref)), { title: 'Uno, corregido' });

    const read = await readAll((c) => s.issues.changedSince(c), settled.next);

    expect(read.items.map((w) => w.title)).toEqual(['Uno, corregido']);
  });

  it("on the write's first try, comments without reading the conversation first", async () => {
    const s = await setup();
    const ref = s.open('Comentar');
    const path = `/repos/${REPO}/issues/${numberOf(ref)}/comments`;
    const before = s.sim.requests.length;

    await s.issues.comment(ref, 'Empiezo', 'k-1', { firstTry: true });
    const firstTry = s.sim.requests.slice(before).map((r) => `${r.method} ${r.path.split('?')[0]}`);
    const retry = await s.issues.comment(ref, 'Empiezo', 'k-1');

    expect(firstTry).toEqual([`GET /repos/${REPO}/issues/${numberOf(ref)}`, `POST ${path}`]);
    expect(retry.id).toBe(String(s.sim.item(REPO, numberOf(ref)).comments[0]!.id));
    expect(s.sim.item(REPO, numberOf(ref)).comments).toHaveLength(1);
  });

  it('keeps the comment key in a hidden marker', async () => {
    const s = await setup();
    const ref = s.open('Comentar');

    const first = await s.issues.comment(ref, 'Empiezo', 'k-1');
    const again = await s.issues.comment(ref, 'Otra vez', 'k-1');

    expect(again).toEqual(first);
    expect(s.sim.item(REPO, numberOf(ref)).comments.map((c) => c.body)).toEqual([`Empiezo\n\n${markerOf('k-1')}`]);
  });

  it('returns rate_limited with its resetAt when reading changes too', async () => {
    const s = await setup();
    s.open('Uno');
    const resetAt = s.sim.rateLimitNext();

    const error = await expectIntegrationError(s.issues.changedSince(null), 'rate_limited');

    expect(error.resetAt?.getTime()).toBe(resetAt.getTime());
  });
});
