import type { RepoEntry } from '../agents/repo-context.js';
import { githubWeb } from '@platform/integrations/github/web.js';

// Linear's API (#101, entrega 2): projects and cycles, read with the
// workspace's API key. Opt-in per repo (`"linear": { "apiKeyEnv": "…" }` in
// repos.json, the key itself in .env); a repo without it, or whose key is
// missing, reads nothing and everything works as before. GitHub stays the
// source of truth: a Linear issue is matched to its GitHub issue by the
// attachment the sync leaves on it (the GitHub issue's URL).

const ENDPOINT = 'https://api.linear.app/graphql';
const TIMEOUT_MS = 15_000;

export function linearKey(entry: RepoEntry): string | null {
  const name = entry.linear?.apiKeyEnv;
  return (name && process.env[name]) || null;
}

async function query<T>(key: string, text: string, variables: Record<string, unknown>): Promise<T> {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: text, variables }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: T; errors?: Array<{ message: string }> };
  if (!res.ok || body.errors?.length || !body.data) throw new Error(`Linear respondió ${res.status}: ${body.errors?.[0]?.message ?? res.statusText}`);
  return body.data;
}

// A key against Linear (#501, Ajustes → Workspaces → Linear): whose it
// is, its organization and its teams, in one call. What doesn't answer says
// why, in words.
export interface LinearCheck {
  ok: boolean;
  error?: string;
  user?: string;
  org?: { name: string; urlKey: string };
  teams?: Array<{ id: string; key: string; name: string }>;
}

export async function checkLinearKey(key: string): Promise<LinearCheck> {
  try {
    const data = await query<{
      viewer: { name: string };
      organization: { name: string; urlKey: string };
      teams: { nodes: Array<{ id: string; key: string; name: string }> };
    }>(key, 'query { viewer { name } organization { name urlKey } teams(first: 100) { nodes { id key name } } }', {});
    return { ok: true, user: data.viewer.name, org: data.organization, teams: data.teams.nodes };
  } catch (error) {
    const message = (error as Error).message;
    return { ok: false, error: /401|authenticat/i.test(message) ? 'Linear no reconoce la key' : message };
  }
}

export type LinearStateType = 'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled';

export interface LinearIssue {
  // The identifier people use ("ENG-214").
  id: string;
  // Linear's own id, for writing to it.
  uuid?: string;
  title: string;
  url: string;
  state: { name: string; type: LinearStateType };
  project?: { id: string; name: string };
  assignee?: string;
  // The GitHub issue it syncs with, in this repo.
  githubNumber?: number;
  cycle?: { number: number; name?: string; current: boolean };
}

export interface LinearCycle {
  team: string;
  number: number;
  name?: string;
  startsAt: string;
  endsAt: string;
  // Issues in the cycle and how many of them were done, one value per day
  // since it started (Linear's own history, the one its cycle graph uses).
  scopeHistory: number[];
  doneHistory: number[];
  issues: LinearIssue[];
}

interface RawIssue {
  id?: string;
  identifier: string;
  title: string;
  url: string;
  state: { name: string; type: LinearStateType };
  project: { id: string; name: string } | null;
  assignee?: { displayName: string } | null;
  cycle?: { number: number; name: string | null; isActive: boolean } | null;
  attachments: { nodes: Array<{ url: string }> };
}

const ISSUE_FIELDS = 'identifier title url state { name type } project { id name } assignee { displayName }';
const issuesPrefix = (entry: RepoEntry) => githubWeb(`${entry.productRepo}/issues/`);

function toIssue(raw: RawIssue, prefix: string): LinearIssue {
  const github = raw.attachments.nodes.map((a) => a.url).find((url) => url.startsWith(prefix));
  const number = github ? Number(/^(\d+)/.exec(github.slice(prefix.length))?.[1]) : NaN;
  return {
    id: raw.identifier,
    ...(raw.id ? { uuid: raw.id } : {}),
    title: raw.title,
    url: raw.url,
    state: raw.state,
    ...(raw.project ? { project: raw.project } : {}),
    ...(raw.assignee ? { assignee: raw.assignee.displayName } : {}),
    ...(Number.isInteger(number) ? { githubNumber: number } : {}),
    ...(raw.cycle ? { cycle: { number: raw.cycle.number, ...(raw.cycle.name ? { name: raw.cycle.name } : {}), current: raw.cycle.isActive } } : {}),
  };
}

const BY_URL_QUERY = `query($urls: [String!], $prefix: String!) {
  issues(first: 100, filter: { attachments: { some: { url: { in: $urls } } } }) {
    nodes { id ${ISSUE_FIELDS} cycle { number name isActive } attachments(first: 3, filter: { url: { startsWith: $prefix } }) { nodes { url } } }
  }
}`;

// The Linear issue of each of these GitHub issues that has one, by number.
export async function linearIssuesFor(entry: RepoEntry, key: string, numbers: number[]): Promise<Map<number, LinearIssue>> {
  const prefix = issuesPrefix(entry);
  const found = new Map<number, LinearIssue>();
  for (let i = 0; i < numbers.length; i += 100) {
    const urls = numbers.slice(i, i + 100).map((n) => `${prefix}${n}`);
    const data = await query<{ issues: { nodes: RawIssue[] } }>(key, BY_URL_QUERY, { urls, prefix });
    for (const raw of data.issues.nodes) {
      const issue = toIssue(raw, prefix);
      if (issue.githubNumber !== undefined) found.set(issue.githubNumber, issue);
    }
  }
  return found;
}

// The team is the one this repo's issues sync with: any issue linked to the
// repo says which, so repos.json doesn't need to.
const CYCLE_QUERY = `query($prefix: String!) {
  issues(first: 1, filter: { attachments: { some: { url: { startsWith: $prefix } } } }) {
    nodes { team { key activeCycle {
      number name startsAt endsAt issueCountHistory completedIssueCountHistory
      issues(first: 250, filter: { state: { type: { neq: "canceled" } } }) {
        nodes { ${ISSUE_FIELDS} attachments(first: 3, filter: { url: { startsWith: $prefix } }) { nodes { url } } }
      }
    } } }
  }
}`;

interface RawCycle {
  number: number;
  name: string | null;
  startsAt: string;
  endsAt: string;
  issueCountHistory: number[];
  completedIssueCountHistory: number[];
  issues: { nodes: RawIssue[] };
}

// The current cycle of the repo's team, or null when it has none running
// (or no issue of the repo is in Linear yet).
export async function currentCycle(entry: RepoEntry, key: string): Promise<LinearCycle | null> {
  const prefix = issuesPrefix(entry);
  const data = await query<{ issues: { nodes: Array<{ team: { key: string; activeCycle: RawCycle | null } }> } }>(key, CYCLE_QUERY, { prefix });
  const team = data.issues.nodes[0]?.team;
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
    issues: cycle.issues.nodes.map((raw) => ({
      ...toIssue(raw, prefix),
      cycle: { number: cycle.number, ...(cycle.name ? { name: cycle.name } : {}), current: true },
    })),
  };
}

// What a new issue can be put in (#101, entrega 3): the team's projects that
// are still going and its cycles that haven't ended, current one first.
export interface LinearPlanning {
  projects: Array<{ id: string; name: string }>;
  cycles: Array<{ id: string; number: number; name?: string; startsAt: string; endsAt: string; current: boolean }>;
  // Who can lead a project made from a meeting (#62).
  people: Array<{ id: string; name: string }>;
}

const PLANNING_QUERY = `query($prefix: String!) {
  issues(first: 1, filter: { attachments: { some: { url: { startsWith: $prefix } } } }) {
    nodes { team {
      projects(first: 100, filter: { state: { nin: ["completed", "canceled"] } }) { nodes { id name } }
      cycles(first: 4, filter: { isPast: { eq: false } }, orderBy: createdAt) { nodes { id number name startsAt endsAt isActive } }
      members(first: 100) { nodes { id name active } }
    } }
  }
}`;

export async function teamPlanning(entry: RepoEntry, key: string): Promise<LinearPlanning | null> {
  type Raw = {
    issues: {
      nodes: Array<{
        team: {
          projects: { nodes: Array<{ id: string; name: string }> };
          cycles: { nodes: Array<{ id: string; number: number; name: string | null; startsAt: string; endsAt: string; isActive: boolean }> };
          members: { nodes: Array<{ id: string; name: string; active: boolean }> };
        };
      }>;
    };
  };
  const data = await query<Raw>(key, PLANNING_QUERY, { prefix: issuesPrefix(entry) });
  const team = data.issues.nodes[0]?.team;
  if (!team) return null;
  return {
    projects: [...team.projects.nodes].sort((a, b) => a.name.localeCompare(b.name, 'es')),
    cycles: team.cycles.nodes
      .map((c) => ({ id: c.id, number: c.number, ...(c.name ? { name: c.name } : {}), startsAt: c.startsAt, endsAt: c.endsAt, current: c.isActive }))
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
    people: team.members.nodes
      .filter((m) => m.active)
      .map((m) => ({ id: m.id, name: m.name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es')),
  };
}

const PROJECT_QUERY = `query($name: String!) { projects(first: 2, filter: { name: { eqIgnoreCase: $name } }) { nodes { id name } } }`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A project named in repos.json, by its id or its name; null if there's no
// such project (or the name matches more than one).
export async function resolveProject(key: string, nameOrId: string): Promise<string | null> {
  if (UUID.test(nameOrId)) return nameOrId;
  const data = await query<{ projects: { nodes: Array<{ id: string }> } }>(key, PROJECT_QUERY, { name: nameOrId });
  return data.projects.nodes.length === 1 ? data.projects.nodes[0].id : null;
}

const UPDATE_MUTATION = `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`;

// Puts a Linear issue in a project and/or a cycle.
export async function updateIssue(key: string, uuid: string, input: { projectId?: string; cycleId?: string }): Promise<void> {
  const data = await query<{ issueUpdate: { success: boolean } }>(key, UPDATE_MUTATION, { id: uuid, input });
  if (!data.issueUpdate.success) throw new Error('Linear no aplicó el cambio');
}

// What ronin reads a meeting's notes against (#62): every project of the
// team, done or not (so a meeting that brings back a finished one says so),
// its cycles that haven't ended and its people.
export interface LinearContext {
  team: string;
  teamId: string;
  projects: Array<{ id: string; name: string; status: string; statusType: string; description?: string; lead?: string }>;
  cycles: LinearPlanning['cycles'];
  people: Array<{ id: string; name: string }>;
}

const CONTEXT_QUERY = `query($prefix: String!) {
  issues(first: 1, filter: { attachments: { some: { url: { startsWith: $prefix } } } }) {
    nodes { team {
      id key
      projects(first: 150) { nodes { id name description status { name type } lead { name } } }
      cycles(first: 4, filter: { isPast: { eq: false } }, orderBy: createdAt) { nodes { id number name startsAt endsAt isActive } }
      members(first: 100) { nodes { id name active } }
    } }
  }
}`;

const DESCRIPTION_MAX = 300;

export async function teamContext(entry: RepoEntry, key: string): Promise<LinearContext | null> {
  type RawProject = { id: string; name: string; description: string | null; status: { name: string; type: string } | null; lead: { name: string } | null };
  type Raw = {
    issues: {
      nodes: Array<{
        team: {
          id: string;
          key: string;
          projects: { nodes: RawProject[] };
          cycles: { nodes: Array<{ id: string; number: number; name: string | null; startsAt: string; endsAt: string; isActive: boolean }> };
          members: { nodes: Array<{ id: string; name: string; active: boolean }> };
        };
      }>;
    };
  };
  const data = await query<Raw>(key, CONTEXT_QUERY, { prefix: issuesPrefix(entry) });
  const team = data.issues.nodes[0]?.team;
  if (!team) return null;
  return {
    team: team.key,
    teamId: team.id,
    projects: team.projects.nodes
      .map((p) => {
        const description = p.description?.replace(/\s+/g, ' ').trim();
        return {
          id: p.id,
          name: p.name,
          status: p.status?.name ?? '',
          statusType: p.status?.type ?? '',
          ...(description ? { description: description.length > DESCRIPTION_MAX ? `${description.slice(0, DESCRIPTION_MAX - 1)}…` : description } : {}),
          ...(p.lead ? { lead: p.lead.name } : {}),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'es')),
    cycles: team.cycles.nodes
      .map((c) => ({ id: c.id, number: c.number, ...(c.name ? { name: c.name } : {}), startsAt: c.startsAt, endsAt: c.endsAt, current: c.isActive }))
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
    people: team.members.nodes.filter((m) => m.active).map((m) => ({ id: m.id, name: m.name })),
  };
}

// A project made from a meeting (#62): in the team, in its Backlog status
// (the workspace's first status of type backlog), with whoever leads it.
// `description` is Linear's one-line summary; `content`, the project's page.
const STATUSES_QUERY = `query { projectStatuses { nodes { id type position } } }`;
const PROJECT_CREATE = `mutation($input: ProjectCreateInput!) { projectCreate(input: $input) { success project { id name url } } }`;
export const PROJECT_SUMMARY_MAX = 255;

export async function createProject(
  key: string,
  project: { name: string; description: string; content: string; teamId: string; leadId?: string },
): Promise<{ id: string; url: string }> {
  const { projectStatuses } = await query<{ projectStatuses: { nodes: Array<{ id: string; type: string; position: number }> } }>(key, STATUSES_QUERY, {});
  const backlog = projectStatuses.nodes.filter((s) => s.type === 'backlog').sort((a, b) => a.position - b.position)[0];
  const summary = project.description.replace(/\s+/g, ' ').trim();
  const input = {
    name: project.name,
    description: summary.length > PROJECT_SUMMARY_MAX ? `${summary.slice(0, PROJECT_SUMMARY_MAX - 1)}…` : summary,
    content: project.content,
    teamIds: [project.teamId],
    ...(backlog ? { statusId: backlog.id } : {}),
    ...(project.leadId ? { leadId: project.leadId } : {}),
  };
  const data = await query<{ projectCreate: { success: boolean; project: { id: string; url: string } | null } }>(key, PROJECT_CREATE, { input });
  if (!data.projectCreate.success || !data.projectCreate.project) throw new Error('Linear no creó el proyecto');
  return { id: data.projectCreate.project.id, url: data.projectCreate.project.url };
}

// A team's active people by its id (#713): the team a workspace chose, for
// someone to say which one they are in Ajustes → Perfil. Its organization
// too, to name it.
const TEAM_PEOPLE_QUERY = `query($id: String!) {
  team(id: $id) { key organization { urlKey } members(first: 100) { nodes { id name active } } }
}`;

export async function teamPeopleById(key: string, teamId: string): Promise<{ team: string; workspace?: string; people: Array<{ id: string; name: string }> }> {
  type Raw = { team: { key: string; organization: { urlKey: string } | null; members: { nodes: Array<{ id: string; name: string; active: boolean }> } } };
  const { team } = await query<Raw>(key, TEAM_PEOPLE_QUERY, { id: teamId });
  return {
    team: team.key,
    ...(team.organization?.urlKey ? { workspace: team.organization.urlKey } : {}),
    people: team.members.nodes
      .filter((m) => m.active)
      .map((m) => ({ id: m.id, name: m.name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es')),
  };
}

// The team's active people, for someone to say which one they are in
// Ajustes → Perfil (#174). Its workspace too, to name it.
const PEOPLE_QUERY = `query($prefix: String!) {
  issues(first: 1, filter: { attachments: { some: { url: { startsWith: $prefix } } } }) {
    nodes { url team { key members(first: 100) { nodes { id name active } } } }
  }
}`;

export async function teamPeople(
  entry: RepoEntry,
  key: string,
): Promise<{ team: string; workspace?: string; people: Array<{ id: string; name: string }> } | null> {
  type Raw = { issues: { nodes: Array<{ url: string; team: { key: string; members: { nodes: Array<{ id: string; name: string; active: boolean }> } } }> } };
  const data = await query<Raw>(key, PEOPLE_QUERY, { prefix: issuesPrefix(entry) });
  const node = data.issues.nodes[0];
  if (!node) return null;
  const workspace = /^https:\/\/linear\.app\/([^/]+)\//.exec(node.url)?.[1];
  return {
    team: node.team.key,
    ...(workspace ? { workspace } : {}),
    people: node.team.members.nodes
      .filter((m) => m.active)
      .map((m) => ({ id: m.id, name: m.name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es')),
  };
}
