import type { ExternalRef } from '../contract/common.js';
import type { ClosedReason, TaskView } from '../contract/issues.js';
import { hasSubWorks, staysWhole, subWorkKey, type SubWorkRef } from '../contract/sub-works.js';
import { adfToMarkdown, markdownToAdf } from './adf.js';
import type { JiraClient } from './client.js';
import { quoted, searchIssues } from './search.js';
import { PROPERTY, type JiraIssueNode } from './types.js';

// A work's tasks as the issues of an epic (#1002). The work's issue is the
// epic when it is one; otherwise ronin makes one with its title, once per
// work, and puts the work's issue in it if it isn't in another. Each task
// is an issue of the epic, made once by its task's key (the issue's `ronin`
// property), of the connection's default type; its summary and detail
// follow the task, with the issues it needs and its change. Merged, it
// closes as done, and the epic ronin made closes with the last one; an
// issue of a task that's gone closes as discarded. One a person closed
// stays closed. A project without an epic type shows nothing, and a single
// task neither: it's the work's issue itself, without an epic.

export interface JiraSubWorksCore {
  readonly connectionId: string;
  readonly site: string;
  readonly client: JiraClient;
  readonly project: string;
  epicType(): Promise<string | null>;
  defaultType(): Promise<string>;
  close(ref: ExternalRef, reason: ClosedReason, as: null): Promise<boolean>;
}

interface ParentNode {
  id: string;
  key: string;
  fields: { summary: string; issuetype?: { hierarchyLevel?: number }; parent?: { key: string } | null };
}

export async function reflectJiraSubWorks(core: JiraSubWorksCore, ref: ExternalRef, tasks: TaskView[]): Promise<SubWorkRef[]> {
  if (!hasSubWorks(tasks)) return [];

  const epicType = await core.epicType();
  if (!epicType) return [];

  const parent = await core.client.request<ParentNode>('GET', `/rest/api/3/issue/${encodeURIComponent(ref.id)}?fields=summary,issuetype,parent`);
  const own = parent.fields.issuetype?.hierarchyLevel !== 1;
  const found = own ? await madeEpic(core, parent, epicType) : parent.key;
  const children = found ? await issuesOf(core, `parent = ${quoted(found)} ORDER BY created ASC`) : [];
  if (staysWhole(tasks, children.some(isTaskChild))) return [];

  const epic = found ?? (await makeEpic(core, parent, epicType));
  const keys = new Map<number, string>();
  const made: SubWorkRef[] = [];
  const refOf = (id: string): ExternalRef => ({ connectionId: core.connectionId, kind: 'work', id });

  for (const task of [...tasks].sort((a, b) => a.position - b.position)) {
    const key = subWorkKey(task);
    const body = bodyOf(task, keys);
    const child = children.find((c) => c.properties?.ronin?.key === key);
    const { id, key: issueKey } = child ?? (await create(core, task.title, body, key, { parent: { key: epic } }));
    keys.set(task.position, issueKey);
    made.push({ task: task.key!, ref: { ...refOf(id), url: `${core.site}/browse/${issueKey}` }, key: issueKey });

    // As JIRA keeps it: what's written comes back from its document format.
    const changed = child && (child.fields.summary !== task.title || adfToMarkdown(child.fields.description) !== adfToMarkdown(markdownToAdf(body)));
    if (changed) await core.client.request('PUT', `/rest/api/3/issue/${id}`, { fields: { summary: task.title, description: markdownToAdf(body) } });
    if (task.state === 'merged') await core.close(refOf(id), 'completed', null);
  }

  const wanted = new Set(tasks.map(subWorkKey));
  for (const gone of children.filter((c) => isTaskChild(c) && !wanted.has(c.properties!.ronin!.key!))) await core.close(refOf(gone.id), 'not_planned', null);
  if (own && tasks.every((t) => t.state === 'merged')) await core.close(refOf(epic), 'completed', null);

  return made;
}

// An issue ronin made for a task.
function isTaskChild(n: JiraIssueNode): boolean {
  return n.properties?.ronin?.key?.startsWith('task:') ?? false;
}

const epicKey = (work: ParentNode) => `epic:${work.id}`;

// The epic ronin made for the work, found by its key.
async function madeEpic(core: JiraSubWorksCore, work: ParentNode, epicType: string): Promise<string | undefined> {
  const mine = await issuesOf(core, `project = ${quoted(core.project)} AND issuetype = ${quoted(epicType)} AND reporter = currentUser() ORDER BY created DESC`);

  return mine.find((n) => n.properties?.ronin?.key === epicKey(work))?.key;
}

// The epic made now; the work's issue goes in it unless it's in another.
async function makeEpic(core: JiraSubWorksCore, work: ParentNode, epicType: string): Promise<string> {
  // tone: keep, «slices» is how ronin names them everywhere.
  const epic = await create(core, work.fields.summary, `Las slices de ${work.key}.`, epicKey(work), { issuetype: { id: epicType } });
  if (!work.fields.parent) await core.client.request('PUT', `/rest/api/3/issue/${work.id}`, { fields: { parent: { key: epic.key } } });

  return epic.key;
}

async function create(
  core: JiraSubWorksCore,
  summary: string,
  body: string,
  key: string,
  fields: Record<string, unknown>,
): Promise<{ id: string; key: string }> {
  return core.client.request<{ id: string; key: string }>('POST', '/rest/api/3/issue', {
    fields: { project: { key: core.project }, issuetype: { id: await core.defaultType() }, summary, description: markdownToAdf(body), ...fields },
    properties: [{ key: PROPERTY, value: { key } }],
  });
}

async function issuesOf(core: JiraSubWorksCore, jql: string): Promise<JiraIssueNode[]> {
  return (await searchIssues(core.client, jql, { max: 100, withKey: true })).issues;
}

function bodyOf(task: TaskView, keys: Map<number, string>): string {
  const needs = (task.dependsOn ?? []).flatMap((n) => keys.get(n) ?? []);

  return [task.body ?? '', ...(needs.length ? [`Depende de ${needs.join(', ')}.`] : []), ...(task.change ? [`Cambio: ${task.change}`] : [])].join('\n\n');
}
