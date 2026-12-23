import type { PlannedWork, TrackerCycle } from '../contract/planned.js';
import type { LinearClient } from './client.js';
import type { LinearStateType } from './queries.js';

// The current cycle of the connection's team, and the project and cycle its
// issues are in (contract/planned.ts, #1294).

interface PlannedNode {
  identifier: string;
  title: string;
  url: string;
  state: { name: string; type: LinearStateType };
  project: { id: string; name: string } | null;
  assignee: { name: string } | null;
  cycle: { number: number; name: string | null; isActive: boolean } | null;
}

interface CycleNode {
  number: number;
  name: string | null;
  startsAt: string;
  endsAt: string;
  issueCountHistory: number[];
  completedIssueCountHistory: number[];
  issues: { nodes: PlannedNode[] };
}

const FIELDS = 'identifier title url state { name type } project { id name } assignee { name } cycle { number name isActive }';

const CYCLE = `query RoninCycle($team: String!) { team(id: $team) { key activeCycle {
  number name startsAt endsAt issueCountHistory completedIssueCountHistory
  issues(first: 250, filter: { state: { type: { nin: ["canceled", "duplicate"] } } }) { nodes { ${FIELDS} } } } } }`;

const PLANNED = `query RoninPlanned($team: ID!, $numbers: [Float!]!, $first: Int!) {
  issues(filter: { team: { id: { eq: $team } }, number: { in: $numbers } }, first: $first, includeArchived: true) { nodes { ${FIELDS} } } }`;

// Issues asked for in one request.
const PAGE = 100;

function toPlanned(n: PlannedNode): PlannedWork {
  return {
    id: n.identifier,
    title: n.title,
    url: n.url,
    state: { name: n.state.name, type: n.state.type },
    ...(n.project ? { project: { id: n.project.id, name: n.project.name } } : {}),
    ...(n.assignee ? { assignee: n.assignee.name } : {}),
    ...(n.cycle ? { cycle: { number: n.cycle.number, ...(n.cycle.name ? { name: n.cycle.name } : {}), current: n.cycle.isActive } } : {}),
  };
}

// null: the team has no cycle running.
export async function linearCycle(client: LinearClient, teamId: string): Promise<TrackerCycle | null> {
  const { team } = await client.request<{ team: { key: string; activeCycle: CycleNode | null } | null }>('RoninCycle', CYCLE, { team: teamId });
  const cycle = team?.activeCycle;
  if (!team || !cycle) return null;

  return {
    team: team.key,
    number: cycle.number,
    ...(cycle.name ? { name: cycle.name } : {}),
    startsAt: cycle.startsAt,
    endsAt: cycle.endsAt,
    scopeHistory: cycle.issueCountHistory,
    doneHistory: cycle.completedIssueCountHistory,
    works: cycle.issues.nodes.map(toPlanned),
  };
}

// By their keys (ENG-12); one that isn't the team's anymore is left out.
export async function linearPlanned(client: LinearClient, teamId: string, keys: string[]): Promise<PlannedWork[]> {
  const asked = new Set(keys);
  const numbers = [...new Set(keys.map((key) => Number(/-(\d+)$/.exec(key)?.[1])).filter(Number.isInteger))];
  const found: PlannedWork[] = [];
  for (let i = 0; i < numbers.length; i += PAGE) {
    const data = await client.request<{ issues: { nodes: PlannedNode[] } }>('RoninPlanned', PLANNED, {
      team: teamId,
      numbers: numbers.slice(i, i + PAGE),
      first: PAGE,
    });
    found.push(...data.issues.nodes.map(toPlanned));
  }

  return found.filter((work) => asked.has(work.id));
}
