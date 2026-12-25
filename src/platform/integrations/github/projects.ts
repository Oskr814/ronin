import type { ProjectRef } from '../contract/code.js';
import type { ExternalRef } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { ExternalProject, ProjectBlocker, ProjectChange, ProjectChild, ProjectsRead } from '../contract/projects.js';
import type { ExternalWork } from '../contract/issues.js';
import type { GithubClient } from './client.js';
import { parseKey, repoOf, type Repo, type RestIssue } from './shared.js';

// GitHub's projects (#954): two things group issues there, and both are
// one: a parent issue with its sub-issues, and a milestone with its issues.
// The issue's own decides which it's in: its parent if it has one, its
// milestone if not. A parent issue is found by its number or its link; a
// milestone, by its name or its link. The changes of an issue are the pull
// requests that close it.
//
// Refs: a parent issue is `owner/repo#20` (its key too), a milestone
// `owner/repo/milestone/3` (no key: GitHub shows only its name).

const CHILDREN = 100;
const CHILD = `number title url state stateReason assignees(first: 1) { nodes { login } } repository { nameWithOwner }
  closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { number url state isDraft author { login } } }`;

const BLOCKED = 'number repository { nameWithOwner } blockedBy(first: 20) { nodes { number repository { nameWithOwner } } }';

export const PROJECTS_Q = {
  parentBlockers: `query RoninParentBlockers($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
    group: issue(number: $number) { issues: subIssues(first: ${CHILDREN}) { nodes { ${BLOCKED} } } } } }`,
  milestoneBlockers: `query RoninMilestoneBlockers($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
    group: milestone(number: $number) { issues(first: ${CHILDREN}, orderBy: { field: CREATED_AT, direction: ASC }) { nodes { ${BLOCKED} } } } } }`,
  parent: `query RoninParentIssue($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
    issue(number: $number) { number title body url state subIssues(first: ${CHILDREN}) { totalCount nodes { ${CHILD} } } } } }`,
  milestone: `query RoninMilestone($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
    milestone(number: $number) { number title description url state issues(first: ${CHILDREN}, orderBy: { field: CREATED_AT, direction: ASC }) { totalCount nodes { ${CHILD} } } } } }`,
  milestones: `query RoninMilestones($owner: String!, $name: String!, $query: String!, $first: Int!) { repository(owner: $owner, name: $name) {
    milestones(first: $first, query: $query, orderBy: { field: DUE_DATE, direction: DESC }) { nodes { number } } } }`,
  of: `query RoninIssueGroup($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
    issue(number: $number) { parent { number url repository { nameWithOwner } } milestone { number url } } } }`,
};

interface ChildNode {
  number: number;
  title: string;
  url: string;
  state: 'OPEN' | 'CLOSED';
  stateReason: string | null;
  assignees?: { nodes: Array<{ login: string }> };
  repository: { nameWithOwner: string };
  closedByPullRequestsReferences?: {
    nodes: Array<{ number: number; url: string; state: 'OPEN' | 'CLOSED' | 'MERGED'; isDraft: boolean; author: { login: string } | null }>;
  };
}

interface ParentNode {
  number: number;
  title: string;
  body: string | null;
  url: string;
  state: 'OPEN' | 'CLOSED';
  subIssues: { totalCount: number; nodes: ChildNode[] };
}

interface MilestoneNode {
  number: number;
  title: string;
  description: string | null;
  url: string;
  state: 'OPEN' | 'CLOSED';
  issues: { totalCount?: number; nodes: ChildNode[] };
}

const ISSUE_LINK = /github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)/i;
const MILESTONE_LINK = /github\.com\/([\w.-]+\/[\w.-]+)\/milestone\/(\d+)/i;
const MILESTONE_ID = /^([\w.-]+\/[\w.-]+)\/milestone\/(\d+)$/;

export interface GithubProjectsOptions {
  connectionId: string;
  client: Pick<GithubClient, 'graphql' | 'paginate'>;
  // The connection's repos: what it searches.
  repos: Repo[];
  // The adapter's own view of an issue.
  toWork: (repo: Repo, issue: RestIssue) => ExternalWork;
}

export class GithubProjects implements ProjectsRead {
  constructor(private readonly opts: GithubProjectsOptions) {}

  async get(ref: ExternalRef): Promise<ExternalProject> {
    const milestone = MILESTONE_ID.exec(ref.id);
    if (milestone) return this.milestone(this.repo(milestone[1]!), Number(milestone[2]));

    const key = parseKey(ref.id);
    if (!key) throw new IntegrationError('not_found', `GitHub: ${ref.id} no es un issue padre ni un milestone`);
    const found = await this.parent(this.repo(key.repo.fullName), key.number);
    if (!found) throw new IntegrationError('not_found', `GitHub: ${ref.id} no tiene sub-issues`);

    return found;
  }

  // A number (#20) or an issue's link: that issue, if it has sub-issues. A
  // milestone's link: that milestone. Any other text, the milestones whose name has it.
  async search(query: string, opts: { first?: number; project?: ProjectRef } = {}): Promise<ExternalProject[]> {
    const q = query.trim();
    const repos = opts.project ? [this.repo(opts.project.repo)] : this.opts.repos;
    const first = Math.min(opts.first ?? 5, 20);
    const milestone = MILESTONE_LINK.exec(q);
    if (milestone) return this.within(repos, milestone[1]!, (repo) => this.milestone(repo, Number(milestone[2])));

    const issue = ISSUE_LINK.exec(q);
    if (issue) return this.within(repos, issue[1]!, (repo) => this.parent(repo, Number(issue[2])));

    const number = /^(?:([\w.-]+\/[\w.-]+))?#?(\d+)$/.exec(q);
    if (number) {
      const found = await Promise.all(
        repos.filter((r) => !number[1] || same(r.fullName, number[1])).map((repo) => this.parent(repo, Number(number[2])).catch(missing)),
      );

      return found.filter((p): p is ExternalProject => Boolean(p)).slice(0, first);
    }
    if (q.length < 2) return [];

    const found: ExternalProject[] = [];
    for (const repo of repos) {
      const data = await this.opts.client.graphql<{ repository: { milestones: { nodes: Array<{ number: number }> } } | null }>(PROJECTS_Q.milestones, {
        owner: repo.owner,
        name: repo.name,
        query: q,
        first,
      });
      for (const m of data.repository?.milestones.nodes ?? []) found.push(await this.milestone(repo, m.number));
    }

    return found.slice(0, first);
  }

  // A parent's sub-issues may be of other repos: each says its own in its link.
  async works(ref: ExternalRef): Promise<ExternalWork[]> {
    const milestone = MILESTONE_ID.exec(ref.id);
    const key = milestone ? null : parseKey(ref.id);
    if (!milestone && !key) throw new IntegrationError('not_found', `GitHub: ${ref.id} no es un issue padre ni un milestone`);
    const repo = this.repo(milestone ? milestone[1]! : key!.repo.fullName);
    const path = milestone
      ? `/repos/${repo.fullName}/issues?milestone=${milestone[2]}&state=all&sort=created&direction=asc`
      : `/repos/${repo.fullName}/issues/${key!.number}/sub_issues`;
    const issues = await this.opts.client.paginate<RestIssue>(path);

    return issues
      .filter((i) => !i.pull_request)
      .flatMap((i) => {
        const own = ISSUE_LINK.exec(i.html_url)?.[1];
        return own ? [this.opts.toWork(repoOf(own), i)] : [];
      });
  }

  async blockers(ref: ExternalRef): Promise<ProjectBlocker[]> {
    const milestone = MILESTONE_ID.exec(ref.id);
    const key = milestone ? null : parseKey(ref.id);
    if (!milestone && !key) throw new IntegrationError('not_found', `GitHub: ${ref.id} no es un issue padre ni un milestone`);
    const repo = this.repo(milestone ? milestone[1]! : key!.repo.fullName);
    type Issue = { number: number; repository: { nameWithOwner: string } };
    const data = await this.opts.client.graphql<{
      repository: { group: { issues: { nodes: Array<Issue & { blockedBy: { nodes: Issue[] } }> } } | null } | null;
    }>(milestone ? PROJECTS_Q.milestoneBlockers : PROJECTS_Q.parentBlockers, {
      owner: repo.owner,
      name: repo.name,
      number: milestone ? Number(milestone[2]) : key!.number,
    });
    const idOf = (i: Issue) => `${i.repository.nameWithOwner}#${i.number}`;

    return (data.repository?.group?.issues.nodes ?? []).flatMap((i) => i.blockedBy.nodes.map((by) => ({ work: idOf(i), needs: idOf(by) })));
  }

  async of(work: ExternalRef): Promise<ExternalRef | null> {
    const key = parseKey(work.id);
    if (!key) throw new IntegrationError('not_found', `GitHub: ${work.id} no es un issue`);
    const repo = key.repo;
    const data = await this.opts.client.graphql<{
      repository: {
        issue: {
          parent: { number: number; url: string; repository: { nameWithOwner: string } } | null;
          milestone: { number: number; url: string } | null;
        } | null;
      } | null;
    }>(PROJECTS_Q.of, { owner: repo.owner, name: repo.name, number: key.number });
    const issue = data.repository?.issue;
    if (!issue) throw new IntegrationError('not_found', `GitHub: ${work.id} no es un issue`);
    if (issue.parent) return this.ref(`${issue.parent.repository.nameWithOwner}#${issue.parent.number}`, issue.parent.url);

    return issue.milestone ? this.ref(`${repo.fullName}/milestone/${issue.milestone.number}`, issue.milestone.url) : null;
  }

  private async parent(repo: Repo, number: number): Promise<ExternalProject | null> {
    const data = await this.opts.client.graphql<{ repository: { issue: ParentNode | null } | null }>(PROJECTS_Q.parent, {
      owner: repo.owner,
      name: repo.name,
      number,
    });
    const issue = data.repository?.issue;
    if (!issue || !issue.subIssues.totalCount) return null;
    const id = `${repo.fullName}#${issue.number}`;

    return {
      ref: this.ref(id, issue.url),
      kind: 'parent',
      key: id,
      title: issue.title,
      body: issue.body ?? '',
      stateName: issue.state.toLowerCase(),
      open: issue.state === 'OPEN',
      url: issue.url,
      children: issue.subIssues.nodes.map(childOf(this.opts.connectionId)),
      ...(issue.subIssues.totalCount > issue.subIssues.nodes.length ? { partial: true as const } : {}),
    };
  }

  private async milestone(repo: Repo, number: number): Promise<ExternalProject> {
    const data = await this.opts.client.graphql<{ repository: { milestone: MilestoneNode | null } | null }>(PROJECTS_Q.milestone, {
      owner: repo.owner,
      name: repo.name,
      number,
    });
    const m = data.repository?.milestone;
    if (!m) throw new IntegrationError('not_found', `GitHub: ${repo.fullName} no tiene el milestone ${number}`);

    return {
      ref: this.ref(`${repo.fullName}/milestone/${m.number}`, m.url),
      kind: 'milestone',
      key: null,
      title: m.title,
      body: m.description ?? '',
      stateName: m.state.toLowerCase(),
      open: m.state === 'OPEN',
      url: m.url,
      children: m.issues.nodes.map(childOf(this.opts.connectionId)),
      ...((m.issues.totalCount ?? 0) > m.issues.nodes.length ? { partial: true as const } : {}),
    };
  }

  // Only in the repos it reads: anything else isn't found.
  private async within(repos: Repo[], fullName: string, read: (repo: Repo) => Promise<ExternalProject | null>): Promise<ExternalProject[]> {
    const repo = repos.find((r) => same(r.fullName, fullName));
    const found = repo ? await read(repo).catch(missing) : null;

    return found ? [found] : [];
  }

  private repo(fullName: string): Repo {
    const repo = this.opts.repos.find((r) => same(r.fullName, fullName));
    if (!repo) throw new IntegrationError('not_found', `GitHub: ${fullName} no es un repositorio de la conexión ${this.opts.connectionId}`);

    return repo;
  }

  private ref(id: string, url: string): ExternalRef {
    return { connectionId: this.opts.connectionId, kind: 'project', id, url };
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const missing = (error: unknown): null => {
  if (error instanceof IntegrationError && error.code === 'not_found') return null;
  throw error;
};

// Closed as completed counts; «not planned» and a duplicate don't.
const childOf =
  (connectionId: string) =>
  (n: ChildNode): ProjectChild => {
    const key = `${n.repository.nameWithOwner}#${n.number}`;

    return {
      ref: { connectionId, kind: 'work', id: key, url: n.url },
      key,
      title: n.title,
      url: n.url,
      stateName: n.state.toLowerCase(),
      open: n.state === 'OPEN',
      done: n.state === 'CLOSED' && n.stateReason !== 'NOT_PLANNED' && n.stateReason !== 'DUPLICATE',
      changes: (n.closedByPullRequestsReferences?.nodes ?? []).map((pr): ProjectChange => ({
        url: pr.url,
        number: pr.number,
        state: pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed' : pr.isDraft ? 'draft' : 'open',
        author: pr.author?.login ?? null,
      })),
      assignee: n.assignees?.nodes[0]?.login ?? null,
    };
  };
