import type { ExternalRef } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { ExternalWork } from '../contract/issues.js';
import { childOf, type ExternalProject, type ProjectBlocker, type ProjectsRead } from '../contract/projects.js';
import { adfToMarkdown } from './adf.js';
import type { JiraClient } from './client.js';
import { quoted, searchIssues, searchWords } from './search.js';
import { isMadeEpic } from './sub-works.js';
import { FIELDS, PROPERTY, type JiraIssueNode } from './types.js';

// JIRA's projects (#954): its epics, with their child issues. An epic is
// an issue of the level above the standard ones (hierarchyLevel 1), as
// JIRA names it in the site's language («Epic», «Épica»): its types are read
// from the project, never by name. Its children are what JQL's `parent`
// finds, in any project.

const KEY = /^[a-z][a-z0-9_]*-\d+$/i;
const BROWSE = /\/browse\/([a-z][a-z0-9_]*-\d+)/i;
const PROJECT_FIELDS = `${FIELDS},issuetype,parent`;
// How many children an epic shows: JQL's page.
const CHILDREN = 100;

interface EpicNode extends JiraIssueNode {
  fields: JiraIssueNode['fields'] & {
    issuetype?: { id: string; hierarchyLevel?: number };
    parent?: { id: string; key: string; fields?: { issuetype?: { hierarchyLevel?: number } } };
  };
}

interface IssueType {
  id: string;
  hierarchyLevel?: number;
}

interface IssueLink {
  type: { name?: string; inward?: string };
  inwardIssue?: { id: string };
}

const blocks = (type: IssueLink['type']) => /^(blocks|bloquea|bloqueos?)$/i.test(type.name ?? '') || /blocked by|bloquead[oa] por/i.test(type.inward ?? '');

export interface JiraProjectsOptions {
  connectionId: string;
  client: JiraClient;
  site: string;
  project: string;
  // The adapter's own view of an issue: its state and whether it's done.
  toWork: (node: JiraIssueNode) => ExternalWork;
}

export class JiraProjects implements ProjectsRead {
  private epicTypes: Promise<string[]> | null = null;

  constructor(private readonly opts: JiraProjectsOptions) {}

  async get(ref: ExternalRef): Promise<ExternalProject> {
    const node = await this.node(ref.id);
    if (!isEpic(node)) throw new IntegrationError('not_found', `JIRA: ${node.key} no es un épico`);

    return this.project(node);
  }

  // A key or a link is read as is; any other text, in the names of the project's epics.
  async search(query: string, opts: { first?: number } = {}): Promise<ExternalProject[]> {
    const q = query.trim();
    const key = KEY.test(q) ? q.toUpperCase() : BROWSE.exec(q)?.[1]?.toUpperCase();
    if (key) {
      const node = await this.node(key).catch((error: unknown) => {
        if (error instanceof IntegrationError && error.code === 'not_found') return null;
        throw error;
      });

      return node && isEpic(node) && node.fields.project.key === this.opts.project ? [await this.project(node)] : [];
    }

    const words = searchWords(q);
    const types = await this.epicTypeIds();
    if (!words || !types.length) return [];

    const page = await searchIssues(
      this.opts.client,
      `project = ${quoted(this.opts.project)} AND issuetype in (${types.join(', ')}) AND summary ~ ${quoted(words)} ORDER BY updated DESC`,
      { max: Math.min(opts.first ?? 5, 20), withKey: true },
    );

    return Promise.all(page.issues.map((n) => this.project(n)));
  }

  async works(ref: ExternalRef): Promise<ExternalWork[]> {
    const { key } = await this.node(ref.id);
    const found: ExternalWork[] = [];
    let token: string | undefined;
    do {
      const page = await searchIssues(this.opts.client, `parent = ${quoted(key)} ORDER BY created ASC`, { max: CHILDREN, ...(token ? { token } : {}) });
      found.push(...page.issues.map((n) => this.opts.toWork(n)));
      token = page.isLast ? undefined : page.nextPageToken;
    } while (token);

    return found;
  }

  // The links of its issues that say «is blocked by»: `inwardIssue` is the
  // one that blocks. The link type is read by its name and its words, since
  // a site can have it in its own language.
  async blockers(ref: ExternalRef): Promise<ProjectBlocker[]> {
    const { key } = await this.node(ref.id);
    const found: ProjectBlocker[] = [];
    let token: string | undefined;
    do {
      const page = await searchIssues(this.opts.client, `parent = ${quoted(key)} ORDER BY created ASC`, {
        max: CHILDREN,
        fields: 'issuelinks',
        ...(token ? { token } : {}),
      });
      for (const node of page.issues as Array<{ id: string; fields: { issuelinks?: IssueLink[] } }>)
        for (const link of node.fields.issuelinks ?? []) if (link.inwardIssue && blocks(link.type)) found.push({ work: node.id, needs: link.inwardIssue.id });
      token = page.isLast ? undefined : page.nextPageToken;
    } while (token);

    return found;
  }

  // Its parent, when the parent is an epic (a sub-task's parent is a standard issue).
  async of(work: ExternalRef): Promise<ExternalRef | null> {
    const parent = (await this.node(work.id)).fields.parent;
    if (!parent || (parent.fields?.issuetype?.hierarchyLevel ?? 0) !== 1) return null;

    return { connectionId: this.opts.connectionId, kind: 'project', id: parent.id, url: `${this.opts.site}/browse/${parent.key}` };
  }

  private async project(node: JiraIssueNode): Promise<ExternalProject> {
    const page = await searchIssues(this.opts.client, `parent = ${quoted(node.key)} ORDER BY created ASC`, { max: CHILDREN });
    const url = `${this.opts.site}/browse/${node.key}`;

    return {
      ref: { connectionId: this.opts.connectionId, kind: 'project', id: node.id, url },
      kind: 'epic',
      key: node.key,
      title: node.fields.summary,
      body: adfToMarkdown(node.fields.description),
      stateName: node.fields.status.name,
      open: node.fields.status.statusCategory.key !== 'done',
      url,
      children: page.issues.map((n) => childOf(this.opts.toWork(n), { started: n.fields.status.statusCategory.key === 'indeterminate' })),
      ...(page.isLast ? {} : { partial: true as const }),
      ...(isMadeEpic(node) ? { madeByRonin: true as const } : {}),
    };
  }

  private node(idOrKey: string): Promise<EpicNode> {
    const params = new URLSearchParams({ fields: PROJECT_FIELDS, properties: PROPERTY });

    return this.opts.client.request<EpicNode>('GET', `/rest/api/3/issue/${encodeURIComponent(idOrKey)}?${params}`);
  }

  // The project's types of the epic's level; read once.
  private epicTypeIds(): Promise<string[]> {
    this.epicTypes ??= this.opts.client
      .request<{ issueTypes?: IssueType[]; values?: IssueType[] }>('GET', `/rest/api/3/issue/createmeta/${encodeURIComponent(this.opts.project)}/issuetypes`)
      .then((data) => (data.issueTypes ?? data.values ?? []).filter((t) => t.hierarchyLevel === 1).map((t) => t.id))
      .catch((error: unknown) => {
        this.epicTypes = null;
        throw error;
      });

    return this.epicTypes;
  }
}

const isEpic = (node: EpicNode) => node.fields.issuetype?.hierarchyLevel === 1;
