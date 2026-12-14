import { describe, expect, it } from 'vitest';
import type { ExternalRef } from '../contract/common.js';
import type { StateMap } from '../contract/states.js';
import { expectIntegrationError } from '../contract-tests/common.js';
import { LinearClient } from './client.js';
import { LinearIssues } from './issues.js';
import { LinearSimulator } from './simulator.js';

// The team's states for Ajustes, and ronin's states moved by the
// connection's mapping of them (#1022).

function setup() {
  const sim = new LinearSimulator();
  const team = sim.addTeam('ENG');
  const settings: { states?: StateMap } = {};
  const issues = new LinearIssues({
    connectionId: 'conn-linear',
    client: new LinearClient(sim.transport, sim.upload),
    profile: 'personal',
    identity: null,
    teamId: team,
    settings: async () => settings,
  });
  const ref = (id: string): ExternalRef => ({ connectionId: 'conn-linear', kind: 'work', id });
  const open = () => ref(sim.createIssue(team, { title: 'Un trabajo' }).id);
  const id = (name: string) => sim.teams.get(team)!.states.find((s) => s.name === name)!.id;

  return { sim, issues, settings, open, id };
}

describe('Linear states by mapping (#1022)', () => {
  it("lists the team's states by category, and suggests what ronin does on its own", async () => {
    const { issues, id } = setup();

    const read = await issues.statuses();

    expect(read.statuses.find((s) => s.name === 'In Review')).toEqual({ id: id('In Review'), name: 'In Review', category: 'indeterminate' });
    expect(read.suggested.in_review).toEqual([id('In Review')]);
    expect(read.suggested.done).toEqual([id('Done')]);
  });

  it('moves to the destination, leaves a work in any status of its row, and closes by the mapping', async () => {
    const { sim, issues, settings, open, id } = setup();
    settings.states = { in_progress: [id('In Review'), id('In Progress')], done: [id('Done')], discarded: [] };
    const a = open();
    const b = open();
    sim.issues.get(b.id)!.stateId = id('In Progress');
    const c = open();

    await issues.reflectState(a, { state: 'in_progress', blocked: false });
    await issues.reflectState(b, { state: 'in_progress', blocked: false });
    await issues.close(c, 'not_planned', null);

    expect(sim.stateOf(a.id).name).toBe('In Review');
    expect(sim.stateOf(b.id).name).toBe('In Progress');
    expect(sim.stateOf(c.id).name).toBe('Done');
  });

  it('blocks a state whose row is empty', async () => {
    const { issues, settings, open } = setup();
    settings.states = { in_progress: [] };

    const moved = issues.reflectState(open(), { state: 'in_progress', blocked: false });

    await expectIntegrationError(moved, 'no_transition');
  });
});
