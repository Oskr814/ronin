import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LinearClient } from './client.js';
import { LinearIssues } from './issues.js';
import { LinearSimulator } from './simulator.js';

// Linear's projects (#954) against the simulated Linear: one with its
// issues, found by name or by its link, done only for a completed state,
// and the project an issue is in.

function setup() {
  const sim = new LinearSimulator();
  const team = sim.addTeam('SAN');
  const issues = new LinearIssues({ connectionId: 'conn-linear', client: new LinearClient(sim.transport), profile: 'personal', identity: null, teamId: team });
  const states = sim.teams.get(team)!.states;
  const stateOf = (type: string) => states.find((s) => s.type === type)!.id;
  const project = {
    id: randomUUID(),
    teamId: team,
    name: 'Checkout en un paso',
    description: 'Envío y pago juntos',
    content: '',
    statusId: null,
    leadId: null,
  };
  sim.projects.set(project.id, project);
  const kid = (title: string, state = 'unstarted') => {
    const made = sim.createIssue(team, { title });
    sim.editIssue(made.id, { projectId: project.id, stateId: stateOf(state) });
    return made;
  };

  return { sim, team, issues, project, kid };
}

describe('Linear projects', () => {
  it('reads one with its issues: completed counts as done, canceled does not', async () => {
    // Arrange
    const { issues, project, kid, sim } = setup();
    const saved = kid('Guardar la dirección', 'completed');
    kid('Validar el stock', 'started');
    kid('Correo de confirmación', 'canceled');
    sim.linkByIntegration(saved.id, 'https://github.com/northwind/shoppingcart/pull/31');

    // Act
    const read = await issues.projects.get({ connectionId: 'conn-linear', kind: 'project', id: project.id });

    // Assert
    expect(read).toMatchObject({ kind: 'project', key: null, title: 'Checkout en un paso', body: 'Envío y pago juntos', open: true });
    expect(read.children.map((c) => [c.key, c.done, c.open])).toEqual([
      ['SAN-1', true, false],
      ['SAN-2', false, true],
      ['SAN-3', false, false],
    ]);
    expect(read.children[0]!.changes).toEqual([{ url: 'https://github.com/northwind/shoppingcart/pull/31', number: 31, state: 'open', author: null }]);
  });

  it('gives all of its issues to import, past the first page', async () => {
    // Arrange
    const { issues, project, kid } = setup();
    for (let i = 0; i < 103; i++) kid(`Paso ${i + 1}`, i === 0 ? 'completed' : 'unstarted');

    // Act
    const works = await issues.projects.works({ connectionId: 'conn-linear', kind: 'project', id: project.id });

    // Assert
    expect(works).toHaveLength(103);
    expect(new Set(works.map((w) => w.key)).size).toBe(103);
    expect(works[0]).toMatchObject({ key: 'SAN-1', status: 'closed', closedReason: 'completed' });
  });

  it('finds one by its name, and by its link pasted whole', async () => {
    // Arrange
    const { issues, project, kid } = setup();
    kid('Validar el stock');
    const link = (await issues.projects.get({ connectionId: 'conn-linear', kind: 'project', id: project.id })).url;

    // Act
    const byName = await issues.projects.search('checkout');
    const byLink = await issues.projects.search(link);
    const none = await issues.projects.search('inventario');

    // Assert
    expect(byName.map((p) => p.ref.id)).toEqual([project.id]);
    expect(byLink.map((p) => p.ref.id)).toEqual([project.id]);
    expect(byLink[0]!.children).toHaveLength(1);
    expect(none).toEqual([]);
  });

  it('tells the project an issue is in, and none for one without', async () => {
    // Arrange
    const { issues, project, kid, sim, team } = setup();
    const inside = kid('Validar el stock');
    const outside = sim.createIssue(team, { title: 'Suelto' });

    // Act
    const of = await issues.projects.of({ connectionId: 'conn-linear', kind: 'work', id: inside.id });
    const none = await issues.projects.of({ connectionId: 'conn-linear', kind: 'work', id: outside.id });

    // Assert
    expect(of).toMatchObject({ connectionId: 'conn-linear', kind: 'project', id: project.id });
    expect(none).toBeNull();
  });

  it('says who has each one, whether it began and which others block it', async () => {
    // Arrange
    const { issues, project, kid, sim } = setup();
    const first = kid('Guardar la dirección', 'started');
    const second = kid('Validar el stock');
    sim.editIssue(first.id, { assigneeId: sim.addUser('ana').id });
    sim.issues.get(second.id)!.blockedBy = [first.id];
    const ref = { connectionId: 'conn-linear', kind: 'project' as const, id: project.id };

    // Act
    const { children } = await issues.projects.get(ref);
    const blockers = await issues.projects.blockers(ref);

    // Assert
    expect(children.map((c) => [c.assignee, c.started])).toEqual([
      ['ana', true],
      [null, false],
    ]);
    expect(blockers).toEqual([{ work: second.id, needs: first.id }]);
  });
});
