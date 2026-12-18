import { describe, expect, it } from 'vitest';
import type { ExternalRef } from '../contract/common.js';
import { expectIntegrationError, readAll } from '../contract-tests/common.js';
import { describeIssuesContract, type IssuesHarness } from '../contract-tests/issues.js';
import { describeIssuesPersonContract } from '../contract-tests/issues-person.js';
import { LinearClient, PLAN_LIMIT } from './client.js';
import { LinearIssues } from './issues.js';
import { LinearSimulator } from './simulator.js';

// The issues contract against LinearIssues and the simulated Linear; then
// what's Linear's own: the states by type, the block as a label, a read of
// several pages, and its errors.

function setup(opts: { review?: boolean; pageSize?: number } = {}) {
  const sim = new LinearSimulator();
  const team = sim.addTeam('ENG', { review: opts.review });
  const ana = sim.addUser('Ana');
  sim.viewerId = ana.id;
  const issues = new LinearIssues({
    connectionId: 'conn-linear',
    client: new LinearClient(sim.transport, sim.upload),
    profile: 'personal',
    identity: ana,
    teamId: team,
    ...(opts.pageSize ? { pageSize: opts.pageSize } : {}),
  });
  sim.addCycle(team, { number: 7, startsAt: '2026-11-10T00:00:00.000Z', endsAt: '2026-11-24T00:00:00.000Z', current: true });
  sim.addCycle(team, { number: 8, startsAt: '2026-11-24T00:00:00.000Z', endsAt: '2026-12-08T00:00:00.000Z' });
  const ref = (id: string): ExternalRef => ({ connectionId: 'conn-linear', kind: 'work', id });
  const open = (title: string) => ref(sim.createIssue(team, { title }).id);
  return { sim, team, ana, issues, ref, open };
}

async function harness(): Promise<IssuesHarness> {
  const { sim, team, issues, ref } = setup();
  const beto = sim.addUser('Beto');
  return {
    integration: issues,
    person: beto,
    missingRef: ref('00000000-0000-0000-0000-000000000000'),
    project: { repo: 'northwind/shoppingcart' },
    world: {
      createWork: async ({ title, body }) => ref(sim.createIssue(team, { title, description: body }).id),
      editWork: async (r, patch) => sim.editIssue(r.id, patch),
      assignToConnection: async (r) => sim.editIssue(r.id, { assigneeId: sim.viewerId }),
      closeWork: async (r) => sim.editIssue(r.id, { stateId: sim.teams.get(team)!.states.find((s) => s.type === 'completed')!.id }),
      commentCount: async (r) => (sim.comments.get(r.id) ?? []).length,
      commentAsPerson: async (r, body) => {
        sim.addComment(r.id, beto.id, body);
        return 'Beto';
      },
      planned: async (r) => {
        const issue = sim.issues.get(r.id)!;
        return { ...(issue.projectId ? { projectId: issue.projectId } : {}), ...(issue.cycleId ? { cycleId: issue.cycleId } : {}) };
      },
      image: async (url) => {
        const file = sim.files.get(url);
        return file ? { name: file.name, contentType: file.contentType, size: file.size } : null;
      },
      subWorks: async (r) => {
        const children = [...sim.issues.values()].filter((i) => i.parentId === r.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return Promise.all(children.map((c) => issues.get(ref(c.id))));
      },
      rateLimitNext: async () => sim.rateLimitNext(),
    },
  };
}

describeIssuesContract('Linear (simulado)', harness);
// Linear doesn't say who wrote it to the simulator: only what was written.
describeIssuesPersonContract('Linear (simulado)', harness);

describe('LinearIssues', () => {
  it("moves the team's states by their type, and in review to its review state", async () => {
    const { sim, issues, open } = setup();
    const ref = open('Exportar');
    const states: string[] = [];

    for (const state of ['in_progress', 'in_review', 'done'] as const) {
      await issues.reflectState(ref, { state, blocked: false });
      states.push(sim.stateOf(ref.id).name);
    }

    expect(states).toEqual(['In Progress', 'In Review', 'Done']);
  });

  it('without a review state, in review stays in progress, and writes nothing', async () => {
    const { sim, issues, open } = setup({ review: false });
    const ref = open('Exportar');
    await issues.reflectState(ref, { state: 'in_progress', blocked: false });
    const writes = sim.calls.filter((c) => c === 'RoninUpdate').length;

    await issues.reflectState(ref, { state: 'in_review', blocked: false });

    expect(sim.stateOf(ref.id).name).toBe('In Progress');
    expect(sim.calls.filter((c) => c === 'RoninUpdate').length).toBe(writes);
  });

  it('shows a block with a label of the team, made once, and keeps the labels of a person', async () => {
    const { sim, team, issues, open } = setup();
    const [a, b] = [open('A'), open('B')];
    const bug = { id: 'l-bug', name: 'Bug' };
    sim.teams.get(team)!.labels.push(bug);
    sim.editIssue(a.id, { labelIds: [bug.id] });

    await issues.reflectState(a, { state: 'in_progress', blocked: true });
    await issues.reflectState(b, { state: 'in_progress', blocked: true });
    await issues.reflectState(a, { state: 'in_progress', blocked: false });

    expect(sim.calls.filter((c) => c === 'RoninLabel')).toHaveLength(1);
    expect(sim.teams.get(team)!.labels.map((l) => l.name)).toEqual(['Bug', 'ronin:blocked']);
    expect(await issues.get(a)).toMatchObject({ blocked: false });
    expect(sim.issues.get(a.id)!.labelIds).toEqual([bug.id]);
    expect(await issues.get(b)).toMatchObject({ blocked: true });
  });

  it('reads what changed across several pages, each work once', async () => {
    const { issues, open } = setup({ pageSize: 2 });
    const refs = ['A', 'B', 'C', 'D', 'E'].map(open);

    const read = await readAll((c) => issues.changedSince(c), null);

    expect(read.items.map((w) => w.ref.id).sort()).toEqual(refs.map((r) => r.id).sort());
    expect((await issues.changedSince(read.next)).items).toEqual([]);
  });

  it('says what a work is: its key, and closed as not planned when canceled', async () => {
    const { issues, open } = setup();
    const ref = open('Descartar');

    await issues.reflectState(ref, { state: 'discarded', blocked: false });

    expect(await issues.get(ref)).toMatchObject({ key: 'ENG-1', status: 'closed', closedReason: 'not_planned', stateName: 'Canceled' });
  });

  it("reads an issue's sub-issues, the oldest first, and not_found for one that isn't there (#1124)", async () => {
    // Arrange
    const { sim, issues, open, ref } = setup();
    const parent = open('Checkout en un paso');
    const first = open('Guardar la dirección');
    const second = open('Cobrar con un clic');
    open('Suelto');
    sim.editIssue(second.id, { parentId: parent.id });
    sim.editIssue(first.id, { parentId: parent.id });

    // Act
    const children = await issues.children(parent);

    // Assert
    expect(children.map((c) => [c.key, c.title])).toEqual([
      ['ENG-2', 'Guardar la dirección'],
      ['ENG-3', 'Cobrar con un clic'],
    ]);
    await expectIntegrationError(issues.children(ref('00000000-0000-0000-0000-000000000000')), 'not_found');
  });

  it("refuses a cursor that isn't its own", async () => {
    const { issues } = setup();

    await expectIntegrationError(issues.changedSince('no-es-un-cursor'), 'invalid');
  });
});

describe('LinearClient', () => {
  const reply = (status: number, body: unknown) => async () => ({ status, headers: { get: () => null }, body });

  it("says unauthorized for a key Linear doesn't take, and transient for its 5xx or the network", async () => {
    const auth = new LinearClient(reply(400, { errors: [{ message: 'Authentication required', extensions: { code: 'AUTHENTICATION_ERROR' } }] }));
    const down = new LinearClient(reply(502, null));
    const offline = new LinearClient(async () => {
      throw new Error('ECONNRESET');
    });

    await expectIntegrationError(auth.request('RoninIssue', ''), 'unauthorized');
    await expectIntegrationError(down.request('RoninIssue', ''), 'transient');
    await expectIntegrationError(offline.request('RoninIssue', ''), 'transient');
  });

  it('says quota_exhausted when the plan has no room for another issue, with what to do', async () => {
    const full = new LinearClient(reply(400, { errors: [{ message: 'usage limit exceeded', extensions: { code: 'INVALID_INPUT' } }] }));

    const refused = full.request('RoninCreate', '');

    await expectIntegrationError(refused, 'quota_exhausted');
    await expect(refused).rejects.toThrow(PLAN_LIMIT);
  });
});

// #501, B6d: what the dashboard offers to delegate, and the change as a link.
describe("Linear's open issues and the change's link", () => {
  it('lists the open issues of the team, the last changed first, without the closed ones', async () => {
    const { sim, issues, open } = setup();
    const first = open('El total');
    const second = open('El recibo');
    const closed = open('El correo');
    await issues.reflectState(closed, { state: 'done', blocked: false });
    sim.editIssue(first.id, { title: 'El total con IVA' });

    const listed = await issues.openWorks({ first: 10 });

    expect(listed.map((w) => [w.key, w.title])).toEqual([
      ['ENG-1', 'El total con IVA'],
      ['ENG-2', 'El recibo'],
    ]);
    expect(listed[1].ref).toMatchObject(second);
  });

  it('links a change once, as an attachment of the issue', async () => {
    const { sim, issues, open } = setup();
    const issue = open('El total');

    await issues.linkChange(issue, { url: 'https://github.com/northwind/shoppingcart/pull/40', title: 'El total' });
    await issues.linkChange(issue, { url: 'https://github.com/northwind/shoppingcart/pull/40', title: 'El total con IVA' });

    expect([...sim.attachments.get(issue.id)!.entries()]).toEqual([['https://github.com/northwind/shoppingcart/pull/40', 'El total con IVA']]);
  });

  it("counts the PR as linked when Linear's GitHub integration linked it first and refuses ronin's", async () => {
    const { sim, issues, open } = setup();
    const issue = open('El total');
    const url = 'https://github.com/northwind/shoppingcart/pull/40';
    sim.linkByIntegration(issue.id, url);

    await issues.linkChange(issue, { url, title: 'El total' });

    expect([...sim.attachments.get(issue.id)!.keys()]).toEqual([url]);
  });

  it('still fails when Linear refuses the link and the issue does not have it', async () => {
    const { sim, issues, open } = setup();
    const issue = open('El total');
    sim.linkByIntegration(issue.id, 'https://github.com/northwind/shoppingcart/pull/40');
    sim.attachments.get(issue.id)!.clear();

    await expect(issues.linkChange(issue, { url: 'https://github.com/northwind/shoppingcart/pull/40', title: 'El total' })).rejects.toThrow(
      'Unable to create issue attachment',
    );
  });
});
