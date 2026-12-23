import type { LinearStateType } from './queries.js';

// What the Linear simulator (simulator.ts) answers of cycles and of where
// its issues are planned (cycles.ts, #1294), as a status and a body. null:
// an operation of another kind.

interface SimPlanned {
  identifier: string;
  title: string;
  teamId: string;
  stateId: string;
  assigneeId: string | null;
  projectId?: string | null;
  cycleId?: string | null;
}

interface SimTeam {
  key: string;
  states: Array<{ id: string; name: string; type: LinearStateType }>;
  cycles: Array<{ id: string; number: number; name: string | null; startsAt: string; endsAt: string; isActive: boolean }>;
}

interface WithCycles {
  readonly teams: Map<string, SimTeam>;
  readonly issues: Map<string, SimPlanned>;
  readonly projects: Map<string, { id: string; name: string }>;
  readonly users: Map<string, { id: string; name: string }>;
}

function plannedNode(sim: WithCycles, issue: SimPlanned) {
  const team = sim.teams.get(issue.teamId)!;
  const state = team.states.find((s) => s.id === issue.stateId)!;
  const project = issue.projectId ? sim.projects.get(issue.projectId) : undefined;

  return {
    identifier: issue.identifier,
    title: issue.title,
    url: `https://linear.app/northwind/issue/${issue.identifier}`,
    state: { name: state.name, type: state.type },
    project: project ? { id: project.id, name: project.name } : null,
    assignee: issue.assigneeId ? sim.users.get(issue.assigneeId)! : null,
    cycle: team.cycles.find((c) => c.id === issue.cycleId) ?? null,
  };
}

export function cycleOp(sim: WithCycles, operation: string, vars: Record<string, unknown>): [number, unknown] | null {
  const ofTeam = () => [...sim.issues.values()].filter((i) => i.teamId === vars.team);

  switch (operation) {
    case 'RoninCycle': {
      const team = sim.teams.get(vars.team as string);
      if (!team) return [200, { data: null, errors: [{ message: 'Entity not found: Team' }] }];
      const active = team.cycles.find((c) => c.isActive);
      const nodes = ofTeam()
        .filter((i) => i.cycleId === active?.id)
        .map((i) => plannedNode(sim, i))
        .filter((n) => !['canceled', 'duplicate'].includes(n.state.type));
      const done = nodes.filter((n) => n.state.type === 'completed').length;
      const activeCycle = active ? { ...active, issueCountHistory: [nodes.length], completedIssueCountHistory: [done], issues: { nodes } } : null;

      return [200, { data: { team: { key: team.key, activeCycle } } }];
    }
    case 'RoninPlanned': {
      const numbers = vars.numbers as number[];
      const nodes = ofTeam().filter((i) => numbers.includes(Number(i.identifier.split('-').at(-1))));

      return [200, { data: { issues: { nodes: nodes.map((i) => plannedNode(sim, i)) } } }];
    }
    default:
      return null;
  }
}
