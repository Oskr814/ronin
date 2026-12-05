import { describe, expect, it } from 'vitest';
import { LinearClient } from './client.js';
import { LinearIssues } from './issues.js';
import { LinearSimulator } from './simulator.js';

// What a Linear team's issues went through (#839), against the simulated Linear.
describe('the activity of a Linear team', () => {
  it('reads every issue the first time, closed or not, and then what changed, from a little before the last read', async () => {
    const sim = new LinearSimulator();
    const team = sim.addTeam('ENG');
    const ana = sim.addUser('Ana');
    const issues = new LinearIssues({
      connectionId: 'conn-linear',
      client: new LinearClient(sim.transport, sim.upload),
      profile: 'personal',
      identity: ana,
      teamId: team,
    });
    const state = (type: string) => sim.teams.get(team)!.states.find((s) => s.type === type)!.id;
    const done = sim.createIssue(team, { title: 'El total' });
    sim.editIssue(done.id, { stateId: state('completed'), assigneeId: ana.id });
    const dropped = sim.createIssue(team, { title: 'El cupón' });
    sim.editIssue(dropped.id, { stateId: state('canceled') });
    sim.createIssue(team, { title: 'El envío' });

    const first = await issues.activity(null, { since: new Date(0) });

    expect(first.items.map((i) => [i.key, i.closedReason, i.assignees.map((a) => a.login)])).toEqual([
      ['ENG-1', 'completed', ['Ana']],
      ['ENG-2', 'not_planned', []],
      ['ENG-3', null, []],
    ]);
    expect(first.items[0]!.closedAt).toEqual(first.items[0]!.updatedAt);

    sim.editIssue(dropped.id, { title: 'El cupón de diciembre' });
    const next = await issues.activity(first.next, { since: new Date(0) });

    // The simulated clock moves a second per change: all of them are within the overlap.
    expect(next.items.find((i) => i.key === 'ENG-2')?.title).toBe('El cupón de diciembre');
  });
});
