import { describe, expect, it } from 'vitest';
import type { ExternalRef } from '../contract/common.js';
import { expectIntegrationError, readAll } from '../contract-tests/common.js';
import { describeIssuesContract, type IssuesHarness } from '../contract-tests/issues.js';
import { describeIssuesPersonContract } from '../contract-tests/issues-person.js';
import { JiraClient } from './client.js';
import { JiraIssues } from './issues.js';
import { JiraSimulator } from './simulator.js';

// The issues contract against JiraIssues and the simulated JIRA; then
// what's JIRA's own: the workflow's statuses by category, a discarded work
// where the project has no canceled status, a read of several pages, the
// key as a hidden property, and searching by key.

const PROJECT = 'APP';

async function setup(opts: { review?: boolean; canceled?: boolean; pageSize?: number; defaultType?: string } = {}) {
  const sim = new JiraSimulator(opts);
  sim.addProject(PROJECT);
  sim.addProject('OTRO');
  const issues = await JiraIssues.connect({
    connectionId: 'conn-jira',
    client: new JiraClient(sim.transport),
    site: sim.site,
    project: PROJECT,
    profile: 'personal',
    ...(opts.pageSize ? { pageSize: opts.pageSize } : {}),
    ...(opts.defaultType ? { settings: async () => ({ defaultType: opts.defaultType }) } : {}),
  });
  const ref = (id: string): ExternalRef => ({ connectionId: 'conn-jira', kind: 'work', id });
  const open = (summary: string, project = PROJECT) => ref(sim.createIssue(project, { summary }).id);

  return { sim, issues, ref, open };
}

async function harness(): Promise<IssuesHarness & { sim: JiraSimulator }> {
  const { sim, issues, ref } = await setup();
  const beto = sim.addUser('Beto');

  return {
    sim,
    integration: issues,
    person: beto,
    missingRef: ref('99999999'),
    project: { repo: 'northwind/shoppingcart' },
    world: {
      createWork: async ({ title, body }) => ref(sim.createIssue(PROJECT, { summary: title, description: body, by: beto.id }).id),
      assignToConnection: async (r) => sim.edit(r.id, { assignee: sim.viewer }),
      closeWork: async (r) => sim.edit(r.id, { statusId: sim.statusNamed('Finalizada').id }),
      editWork: async (r, patch) => sim.edit(r.id, { summary: patch.title }),
      commentCount: async (r) => (sim.comments.get(r.id) ?? []).length,
      commentAsPerson: async (r, body) => {
        sim.addComment(r.id, beto.id, body);
        return 'Beto';
      },
      noTransition: async () => {
        const made = ref(sim.createIssue(PROJECT, { summary: 'Sin atajo' }).id);
        sim.forbidden.add('Tareas por hacer → Finalizada');
        return { ref: made, state: 'done' };
      },
      // The issues of the epic its slices are in: the work's own, or the one ronin made and put it in (#1002).
      subWorks: async (r) => {
        const work = sim.issues.get(r.id)!;
        const epic = work.type === '1' ? work.key : work.parent;
        const children = [...sim.issues.values()].filter((i) => epic && i.parent === epic && i.property?.key?.startsWith('task:'));

        return Promise.all(children.map((c) => issues.get(ref(c.id))));
      },
      rateLimitNext: async () => sim.rateLimitNext(),
    },
  };
}

describeIssuesContract('JIRA (simulado)', harness);

describeIssuesPersonContract('JIRA (simulado)', async () => {
  const h = await harness();

  return {
    ...h,
    authors: {
      work: async (r) => h.sim.issues.get(r.id)!.reporter,
      comment: async (r, c) => (h.sim.comments.get(r.id) ?? []).find((x) => x.id === c.id)?.author ?? null,
    },
  };
});

describe('JiraIssues', () => {
  it('is a person: their account, their time zone, and transitions without tasks or planning', async () => {
    const { sim, issues } = await setup();

    expect(issues.actor).toEqual({ profile: 'personal', distinctActor: false, identity: { id: sim.viewer, login: 'ronin' } });
    expect(issues.capabilities).toEqual({
      tasks: 'none',
      subWorks: true,
      customStates: true,
      transitions: true,
      webhooks: false,
      proposals: false,
      planning: false,
      personWrites: false,
    });
  });

  it('offers the standard issue types, a task by default, and creates as the one asked', async () => {
    const { sim, issues } = await setup();

    const types = await issues.workTypes();
    const asTask = await issues.createAs({ title: 'Exportar', body: '', project: { repo: 'northwind/shoppingcart' } }, null);
    const asStory = await issues.createAs({ title: 'Importar', body: '', project: { repo: 'northwind/shoppingcart' }, type: '2' }, null);

    expect(types).toEqual([
      { id: '2', name: 'Historia', default: false },
      { id: '3', name: 'Tarea', default: true },
    ]);
    expect(sim.issues.get(asTask.ref.id)?.type).toBe('3');
    expect(sim.issues.get(asStory.ref.id)?.type).toBe('2');
  });

  it("creates as the connection's default type, and refuses one the project doesn't have", async () => {
    const { sim, issues } = await setup({ defaultType: '2' });

    const made = await issues.create({ title: 'Exportar', body: '', project: { repo: 'northwind/shoppingcart' } }, 'k-1');
    const types = await issues.workTypes();

    expect(sim.issues.get(made.ref.id)?.type).toBe('2');
    expect(types.find((t) => t.default)?.name).toBe('Historia');
    await expectIntegrationError(issues.createAs({ title: 'Épica', body: '', project: { repo: 'northwind/shoppingcart' }, type: '1' }, null), 'invalid');
  });

  it('a default type the project no longer has falls back to a task', async () => {
    const { issues } = await setup({ defaultType: '99' });

    const types = await issues.workTypes();

    expect(types.find((t) => t.default)?.name).toBe('Tarea');
  });

  it("moves the workflow's statuses by category, and in review to its review status", async () => {
    const { sim, issues, open } = await setup();
    const ref = open('Exportar');
    const names: string[] = [];

    for (const state of ['ready', 'in_progress', 'in_review', 'done'] as const) {
      await issues.reflectState(ref, { state, blocked: false });
      names.push(sim.statusOf(ref.id).name);
    }

    expect(names).toEqual(['Tareas por hacer', 'En curso', 'En revisión', 'Finalizada']);
  });

  it('without a review status, in review stays in progress and writes nothing', async () => {
    const { sim, issues, open } = await setup({ review: false });
    const ref = open('Exportar');
    await issues.reflectState(ref, { state: 'in_progress', blocked: false });
    const before = sim.requests.length;

    await issues.reflectState(ref, { state: 'in_review', blocked: false });

    expect(sim.statusOf(ref.id).name).toBe('En curso');
    expect(sim.requests.slice(before).filter((r) => !r.startsWith('GET'))).toEqual([]);
  });

  it('discards to a canceled status if there is one, if not to done with a label that stays until a person reopens it', async () => {
    const withCanceled = await setup({ canceled: true });
    const plain = await setup();
    const a = withCanceled.open('Descartar');
    const b = plain.open('Descartar');

    await withCanceled.issues.reflectState(a, { state: 'discarded', blocked: false });
    await plain.issues.reflectState(b, { state: 'discarded', blocked: false });
    const discarded = await plain.issues.get(b);
    await plain.issues.reflectState(b, { state: 'in_progress', blocked: false });
    const stillDiscarded = await plain.issues.get(b);
    plain.sim.edit(b.id, { statusId: plain.sim.statusNamed('Tareas por hacer').id });
    await plain.issues.reflectState(b, { state: 'in_progress', blocked: false });

    expect(withCanceled.sim.statusOf(a.id).name).toBe('Cancelada');
    expect(withCanceled.sim.issues.get(a.id)!.labels).toEqual([]);
    expect(discarded).toMatchObject({ status: 'closed', closedReason: 'not_planned', stateName: 'Finalizada' });
    expect(stillDiscarded).toMatchObject({ status: 'closed', closedReason: 'not_planned', stateName: 'Finalizada' });
    expect(await plain.issues.get(b)).toMatchObject({ status: 'open', closedReason: null, stateName: 'En curso' });
    expect(plain.sim.issues.get(b.id)!.labels).toEqual([]);
  });

  it('keeps the key in a property, not in the description, and the body as Markdown', async () => {
    const { sim, issues } = await setup();

    const work = await issues.create({ title: 'Pedido', body: '## Qué\n\n- **CSV**\n- `PDF`', project: { repo: 'northwind/shoppingcart' } }, 'k-1');

    const stored = sim.issues.get(work.ref.id)!;
    expect(stored.property).toEqual({ key: 'k-1' });
    expect(JSON.stringify(stored.description)).not.toContain('k-1');
    expect(work.body).toBe('## Qué\n\n- **CSV**\n- `PDF`');
    expect(work.url).toBe(`${sim.site}/browse/${work.key}`);
  });

  it('reads what changed over several pages, and the same minute again without repeating', async () => {
    const { issues, open } = await setup({ pageSize: 2 });
    const refs = ['A', 'B', 'C'].map((t) => open(t));

    const read = await readAll((c) => issues.changedSince(c), null);
    const again = await issues.changedSince(read.next);

    expect(read.items.map((w) => w.ref.id)).toEqual(refs.map((r) => r.id));
    expect(again.items).toEqual([]);
  });

  it("searches by key only in its project, and by text in its project's issues", async () => {
    const { sim, issues, open } = await setup();
    const mine = open('Exportar pedidos');
    open('Exportar facturas', 'OTRO');

    const byKey = await issues.search(sim.issues.get(mine.id)!.key.toLowerCase());
    const otherKey = await issues.search('OTRO-1');
    const missing = await issues.search('APP-999');
    const byText = await issues.search('exportar');
    const operators = await issues.search('"exportar" -(pedidos)');

    expect(byKey.map((w) => w.ref.id)).toEqual([mine.id]);
    expect(otherKey).toEqual([]);
    expect(missing).toEqual([]);
    expect(byText.map((w) => w.ref.id)).toEqual([mine.id]);
    expect(operators.map((w) => w.ref.id)).toEqual([mine.id]);
  });

  it('links a change once per URL', async () => {
    const { sim, issues, open } = await setup();
    const ref = open('Con PR');

    await issues.linkChange(ref, { url: 'https://github.com/northwind/shoppingcart/pull/7', title: 'PR #7' });
    await issues.linkChange(ref, { url: 'https://github.com/northwind/shoppingcart/pull/7', title: 'PR #7: exportar' });

    expect([...sim.remoteLinks.get(ref.id)!]).toEqual([['https://github.com/northwind/shoppingcart/pull/7', 'PR #7: exportar']]);
  });

  it('takes the link to a change out, and nothing when it is not there (#945)', async () => {
    const { sim, issues, open } = await setup();
    const ref = open('Con PR vinculado');
    await issues.linkChange(ref, { url: 'https://github.com/northwind/shoppingcart/pull/7', title: 'PR #7' });

    await issues.unlinkChange(ref, 'https://github.com/northwind/shoppingcart/pull/7');
    await issues.unlinkChange(ref, 'https://github.com/northwind/shoppingcart/pull/7');

    expect([...sim.remoteLinks.get(ref.id)!]).toEqual([]);
  });

  it("reads an epic's issues, in any project, the oldest first (#1124)", async () => {
    // Arrange
    const { sim, issues, open } = await setup();
    const epic = open('Checkout en un paso');
    const { key } = sim.issues.get(epic.id)!;
    const first = sim.createIssue(PROJECT, { summary: 'Guardar la dirección' });
    const second = sim.createIssue('OTRO', { summary: 'Cobrar con un clic' });
    sim.createIssue(PROJECT, { summary: 'Suelto' });
    first.parent = key;
    second.parent = key;

    // Act
    const children = await issues.children(epic);

    // Assert
    expect(children.map((c) => [c.key, c.title])).toEqual([
      [first.key, 'Guardar la dirección'],
      [second.key, 'Cobrar con un clic'],
    ]);
  });

  it('advances a work one status forward in its workflow, never back nor to a canceled one (#945)', async () => {
    const { sim, issues, open } = await setup({ canceled: true });
    const ref = open('Con PR mergeado');
    const status = () => sim.statusOf(ref.id).name;

    const moves = [await issues.advance(ref), status(), await issues.advance(ref), status(), await issues.advance(ref), status(), await issues.advance(ref)];

    expect(moves).toEqual(['En curso', 'En curso', 'En revisión', 'En revisión', 'Finalizada', 'Finalizada', null]);
  });

  it('advances from in progress straight to done when the workflow has no status for review (#945)', async () => {
    const { sim, issues, open } = await setup({ review: false });
    const ref = open('Sin revisión');
    await issues.advance(ref);

    const to = await issues.advance(ref);

    expect([to, sim.statusOf(ref.id).name]).toEqual(['Finalizada', 'Finalizada']);
  });

  it('says the line that ties a change by its key', async () => {
    const { sim, issues, open } = await setup();
    const ref = open('Con un cambio');
    const { key } = sim.issues.get(ref.id)!;

    expect(await issues.changeReference(ref, { closes: true, project: { repo: 'northwind/shoppingcart' } })).toBe(`Resuelve ${key}`);
    expect(await issues.changeReference(ref, { closes: false, project: { repo: 'northwind/shoppingcart' } })).toBe(`Parte de ${key}`);
  });

  it('says unauthorized when JIRA does not take the token, and invalid for a project it does not have', async () => {
    const { sim, issues } = await setup();
    const wrong = new JiraIssues({
      connectionId: 'conn-jira',
      client: new JiraClient(async () => ({ status: 401, headers: { get: () => null }, body: { errorMessages: ['Client must be authenticated'] } })),
      site: sim.site,
      project: PROJECT,
      profile: 'personal',
      identity: null,
    });
    const elsewhere = new JiraIssues({
      connectionId: 'conn-jira',
      client: new JiraClient(sim.transport),
      site: sim.site,
      project: 'NADA',
      profile: 'personal',
      identity: null,
    });

    await expectIntegrationError(wrong.openWorks(), 'unauthorized');
    await expectIntegrationError(elsewhere.create({ title: 'X', body: '', project: { repo: 'northwind/shoppingcart' } }, 'k'), 'not_found');
    expect(issues.connectionId).toBe('conn-jira');
  });
});

describe("reading an issue's comments", () => {
  it('asks for the issue and its comments at once, by its id or its key', async () => {
    // Arrange
    const { sim, issues, ref } = await setup();
    const made = sim.createIssue(PROJECT, { summary: 'Con comentarios' });
    const beto = sim.addUser('Beto');
    sim.addComment(made.id, beto.id, 'Hola');

    // Act
    const byId = await issues.comments(ref(made.id));
    const byKey = await issues.comments(ref(made.key));

    // Assert
    expect(byId.map((c) => c.body)).toEqual(['Hola']);
    expect(byKey).toEqual(byId);
  });
});
