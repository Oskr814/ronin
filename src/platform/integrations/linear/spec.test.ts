import { describe, expect, it } from 'vitest';
import type { ExternalRef } from '../contract/common.js';
import type { PlacedSpec, TaskView } from '../contract/issues.js';
import { LinearClient } from './client.js';
import { LinearIssues } from './issues.js';
import { LinearSimulator } from './simulator.js';

// A spec approved in ronin, as a Linear project (#1141).

function setup() {
  const sim = new LinearSimulator();
  const team = sim.addTeam('ENG');
  const issues = new LinearIssues({
    connectionId: 'conn-linear',
    client: new LinearClient(sim.transport, sim.upload),
    profile: 'personal',
    identity: null,
    teamId: team,
  });
  const ref = (id: string): ExternalRef => ({ connectionId: 'conn-linear', kind: 'work', id });

  return { sim, team, issues, ref };
}

const spec: PlacedSpec = {
  title: 'Descuentos por volumen',
  summary: 'Un descuento por cliente.',
  link: 'https://ronin.example.test/default/issues/ENG-1',
  files: [
    { path: 'design.md', content: '# Cómo' },
    { path: 'spec.md', content: '# Descuentos por volumen' },
  ],
};

const task = (position: number): TaskView => ({
  position,
  title: `La parte ${position}`,
  state: 'pending',
  change: null,
  key: `t-${position}`,
  body: 'Lo que hace',
  dependsOn: [],
});

describe('LinearIssues: a spec approved in ronin (#1141)', () => {
  it('makes its project once, with its files as documents and the issue in it, and its parts go there too', async () => {
    // Arrange
    const { sim, team, issues, ref } = setup();
    const work = sim.createIssue(team, { title: 'Descuentos' });

    // Act
    const placed = await issues.placeSpec(ref(work.id), spec, 'spec:s1');
    const again = await issues.placeSpec(ref(work.id), spec, 'spec:s1');
    await issues.reflectTasks(ref(work.id), [task(1), task(2)]);

    // Assert
    const [project] = [...sim.projects.values()];
    expect(sim.projects.size).toBe(1);
    expect(project).toMatchObject({ name: 'Descuentos por volumen', description: 'Un descuento por cliente.' });
    expect(project!.content).toContain('[El spec, aprobado en ronin](https://ronin.example.test/default/issues/ENG-1)');
    expect(placed).toEqual({ url: `https://linear.app/northwind/project/${project!.id}` });
    expect(again).toEqual(placed);
    expect(sim.documents.get(project!.id)).toEqual([
      expect.objectContaining({ title: 'Diseño', content: '# Cómo' }),
      expect.objectContaining({ title: 'Spec', content: '# Descuentos por volumen' }),
    ]);
    const parts = [...sim.issues.values()].filter((i) => i.parentId === work.id);
    expect([work, ...parts].map((i) => i.projectId)).toEqual([project!.id, project!.id, project!.id]);
  });

  it("leaves an issue already in a project of the team's where it is, and makes none", async () => {
    // Arrange
    const { sim, team, issues, ref } = setup();
    const theirs = await issues.createProject({ name: 'Q1', description: '', content: '' }, 'meeting:1');
    const work = sim.createIssue(team, { title: 'Descuentos' });
    sim.editIssue(work.id, { projectId: theirs.id });

    // Act
    const placed = await issues.placeSpec(ref(work.id), spec, 'spec:s1');

    // Assert
    expect(placed).toBeNull();
    expect(sim.projects.size).toBe(1);
    expect(work.projectId).toBe(theirs.id);
  });

  it('says it made that project, and not one of a meeting, and completes it (#1352)', async () => {
    // Arrange
    const { sim, team, issues, ref } = setup();
    const work = sim.createIssue(team, { title: 'Descuentos' });
    await issues.placeSpec(ref(work.id), spec, 'spec:s1');
    const [made] = [...sim.projects.keys()];
    const theirs = await issues.createProject({ name: 'Q1', description: '', content: '' }, 'meeting:1');
    const projectRef = (id: string): ExternalRef => ({ connectionId: 'conn-linear', kind: 'project', id });

    // Act
    const before = await issues.projects.get(projectRef(made!));
    await issues.completeProject(projectRef(made!));
    const after = await issues.projects.get(projectRef(made!));

    // Assert
    expect(before).toMatchObject({ madeByRonin: true, open: true });
    expect(after).toMatchObject({ madeByRonin: true, open: false, stateName: 'Completed' });
    expect((await issues.projects.get(projectRef(theirs.id))).madeByRonin).toBeUndefined();
  });
});
