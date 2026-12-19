import { describe, expect, it } from 'vitest';
import type { ExternalRef } from '../contract/common.js';
import type { TaskView } from '../contract/issues.js';
import { JiraClient } from './client.js';
import { JiraIssues } from './issues.js';
import { JiraSimulator } from './simulator.js';

// A work's slices as the issues of an epic (#1002): the one ronin makes for
// the work, or the work's own when it's an epic.

const PROJECT = 'APP';

async function setup() {
  const sim = new JiraSimulator();
  sim.addProject(PROJECT);
  const issues = await JiraIssues.connect({
    connectionId: 'conn-jira',
    client: new JiraClient(sim.transport),
    site: sim.site,
    project: PROJECT,
    profile: 'personal',
  });
  const ref = (id: string): ExternalRef => ({ connectionId: 'conn-jira', kind: 'work', id });
  const epics = () => [...sim.issues.values()].filter((i) => i.type === '1');
  const childrenOf = (epic: string) => [...sim.issues.values()].filter((i) => i.parent === epic);

  return { sim, issues, ref, epics, childrenOf };
}

const task = (position: number, state: TaskView['state'] = 'pending'): TaskView => ({
  position,
  title: `La slice ${position}`,
  state,
  change: null,
  key: `t-${position}`,
  body: `Lo que hace la ${position}`,
  dependsOn: [],
});

describe('JiraIssues: the slices in an epic (#1002)', () => {
  it("makes one epic for a work once, with its title, puts the work's issue in it and the slices too", async () => {
    const { sim, issues, ref, epics, childrenOf } = await setup();
    const work = sim.createIssue(PROJECT, { summary: 'Exportar pedidos' });

    await issues.reflectTasks(ref(work.id), [task(1), task(2)]);
    await issues.reflectTasks(ref(work.id), [task(1), task(2)]);

    expect(epics().map((e) => e.summary)).toEqual(['Exportar pedidos']);
    const epic = epics()[0]!.key;
    expect(work.parent).toBe(epic);
    expect(
      childrenOf(epic)
        .filter((c) => c.id !== work.id)
        .map((c) => c.summary),
    ).toEqual(['La slice 1', 'La slice 2']);
  });

  it('leaves a work already in another epic where it is', async () => {
    const { sim, issues, ref, epics } = await setup();
    const work = sim.createIssue(PROJECT, { summary: 'Exportar pedidos' });
    sim.issues.get(work.id)!.parent = 'APP-99';

    await issues.reflectTasks(ref(work.id), [task(1), task(2)]);

    expect(work.parent).toBe('APP-99');
    expect(epics()).toHaveLength(1);
  });

  it('puts the slices in the work itself when it is an epic, without making another', async () => {
    const { sim, issues, ref, epics, childrenOf } = await setup();
    const work = sim.createIssue(PROJECT, { summary: 'Exportar pedidos' });
    work.type = '1';

    await issues.reflectTasks(ref(work.id), [task(1), task(2)]);

    expect(epics().map((e) => e.id)).toEqual([work.id]);
    expect(childrenOf(work.key).map((c) => c.summary)).toEqual(['La slice 1', 'La slice 2']);
  });

  it('closes the epic it made with the last slice merged', async () => {
    const { sim, issues, ref, epics } = await setup();
    const work = sim.createIssue(PROJECT, { summary: 'Exportar pedidos' });
    await issues.reflectTasks(ref(work.id), [task(1), task(2)]);

    await issues.reflectTasks(ref(work.id), [task(1, 'merged'), task(2, 'merged')]);

    expect((await issues.get(ref(epics()[0]!.id))).status).toBe('closed');
    expect((await issues.get(ref(work.id))).status).toBe('open');
  });

  it('makes no epic for a single slice, and makes it once the plan has another', async () => {
    const { sim, issues, ref, epics } = await setup();
    const work = sim.createIssue(PROJECT, { summary: 'Exportar pedidos' });
    const before = sim.issues.size;

    await issues.reflectTasks(ref(work.id), [task(1)]);
    const alone = sim.issues.size;
    await issues.reflectTasks(ref(work.id), [task(1), task(2)]);

    expect(alone).toBe(before);
    expect(work.parent).toBe(epics()[0]!.key);
    expect(epics()).toHaveLength(1);
  });

  it('closes the epic of a plan cut down to one slice when it merges', async () => {
    const { sim, issues, ref, epics } = await setup();
    const work = sim.createIssue(PROJECT, { summary: 'Exportar pedidos' });
    await issues.reflectTasks(ref(work.id), [task(1), task(2)]);

    await issues.reflectTasks(ref(work.id), [task(1, 'merged')]);

    expect((await issues.get(ref(epics()[0]!.id))).status).toBe('closed');
  });

  it('makes nothing for slices without their detail', async () => {
    const { sim, issues, ref } = await setup();
    const work = sim.createIssue(PROJECT, { summary: 'Exportar pedidos' });
    const before = sim.issues.size;

    await issues.reflectTasks(ref(work.id), [{ position: 1, title: 'La slice 1', state: 'pending', change: null }]);

    expect(sim.issues.size).toBe(before);
  });
});
