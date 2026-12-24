import type { ExternalRef, IdentityRef } from '../contract/common.js';
import type { ClosedReason, PlacedSpec, TaskView } from '../contract/issues.js';
import { createAssigned, hasSubWorks, staysWhole, subWorkKey, type SubWorkRef } from '../contract/sub-works.js';
import { log } from '@platform/logger.js';
import { isIntegrationError, type IntegrationErrorCode } from '../contract/errors.js';
import { specText } from '../contract/spec-text.js';
import { adfToMarkdown, markdownToAdf, type AdfNode } from './adf.js';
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
  fields: { summary: string; issuetype?: { hierarchyLevel?: number }; parent?: { key: string } | null; description?: AdfNode | null };
}

export async function reflectJiraSubWorks(core: JiraSubWorksCore, ref: ExternalRef, tasks: TaskView[], assignee?: IdentityRef): Promise<SubWorkRef[]> {
  if (!hasSubWorks(tasks)) return [];

  const epicType = await core.epicType();
  if (!epicType) return [];

  const parent = await core.client.request<ParentNode>('GET', `/rest/api/3/issue/${encodeURIComponent(ref.id)}?fields=summary,issuetype,parent`);
  const own = parent.fields.issuetype?.hierarchyLevel !== 1;
  const refOf = (id: string): ExternalRef => ({ connectionId: core.connectionId, kind: 'work', id });
  const found = own ? await madeEpic(core, parent, epicType) : parent.key;
  const children = found ? await issuesOf(core, `parent = ${quoted(found)} ORDER BY created ASC`) : [];
  if (staysWhole(tasks, children.some(isTaskChild))) {
    // A spec's epic made before its plan (placeJiraSpec) closes with its only task.
    if (own && found) await closeEpic(core, refOf(found), tasks, children, parent.id);
    return [];
  }

  const epic = found ?? (await makeEpic(core, parent, epicType));
  const keys = new Map<number, string>();
  const made: SubWorkRef[] = [];

  for (const task of [...tasks].sort((a, b) => a.position - b.position)) {
    const key = subWorkKey(task);
    const body = bodyOf(task, keys);
    const child = children.find((c) => c.properties?.ronin?.key === key);
    const { id, key: issueKey } =
      child ?? (await createAssigned(assignee, (who) => create(core, task.title, body, key, { parent: { key: epic }, ...assigneeOf(who) })));
    keys.set(task.position, issueKey);
    made.push({ task: task.key!, ref: { ...refOf(id), url: `${core.site}/browse/${issueKey}` }, key: issueKey });

    // As JIRA keeps it: what's written comes back from its document format.
    const changed = child && (child.fields.summary !== task.title || adfToMarkdown(child.fields.description) !== adfToMarkdown(markdownToAdf(body)));
    if (changed) await core.client.request('PUT', `/rest/api/3/issue/${id}`, { fields: { summary: task.title, description: markdownToAdf(body) } });
    if (task.state === 'merged') await core.close(refOf(id), 'completed', null);
  }

  const wanted = new Set(tasks.map(subWorkKey));
  for (const gone of children.filter((c) => isTaskChild(c) && !wanted.has(c.properties!.ronin!.key!))) await core.close(refOf(gone.id), 'not_planned', null);
  if (own) await closeEpic(core, refOf(epic), tasks, children, parent.id);

  return made;
}

// The epic ronin made, with its last task merged, unless a person put in it
// an issue that's still open: then it closes once that one does (#1352,
// domains/model/projects/complete.ts). One JIRA doesn't let it close (its
// workflow, a permission) stays as it is, and the work isn't blocked for it.
async function closeEpic(core: JiraSubWorksCore, epic: ExternalRef, tasks: TaskView[], children: JiraIssueNode[], work: string): Promise<void> {
  if (!tasks.every((t) => t.state === 'merged')) return;
  if (children.some((c) => c.id !== work && !isTaskChild(c) && c.fields.status.statusCategory.key !== 'done')) return;

  try {
    await core.close(epic, 'completed', null);
  } catch (error) {
    if (!['no_transition', 'forbidden', 'invalid', 'unsupported'].some((code) => isIntegrationError(error, code as IntegrationErrorCode))) throw error;
    log.error(`JIRA: no se pudo completar el épico ${epic.id}`, error);
  }
}

// A spec approved in ronin, in the epic of its parts (#1141): the one ronin
// makes for the work, made now if it isn't yet, with the spec as its
// description. An issue that's an epic itself keeps what a person wrote,
// with the spec after it. A project without an epic type: nothing.
export async function placeJiraSpec(core: JiraSubWorksCore, ref: ExternalRef, spec: PlacedSpec): Promise<{ url: string } | null> {
  const epicType = await core.epicType();
  if (!epicType) return null;

  const work = await core.client.request<ParentNode>('GET', `/rest/api/3/issue/${encodeURIComponent(ref.id)}?fields=summary,issuetype,parent,description`);
  const text = specText(spec);
  if (work.fields.issuetype?.hierarchyLevel === 1) {
    const body = adfToMarkdown(work.fields.description).trimEnd();
    if (!body.includes(`(${spec.link})`)) await setDescription(core, work.id, `${body ? `${body}\n\n` : ''}## Spec\n\n${text}`);
    return { url: `${core.site}/browse/${work.key}` };
  }

  const epic = (await madeEpic(core, work, epicType)) ?? (await makeEpic(core, work, epicType));
  const now = await core.client.request<ParentNode>('GET', `/rest/api/3/issue/${encodeURIComponent(epic)}?fields=summary,description`);
  if (adfToMarkdown(now.fields.description) !== adfToMarkdown(markdownToAdf(text))) await setDescription(core, epic, text);

  return { url: `${core.site}/browse/${epic}` };
}

function setDescription(core: JiraSubWorksCore, issue: string, text: string) {
  return core.client.request('PUT', `/rest/api/3/issue/${encodeURIComponent(issue)}`, { fields: { description: markdownToAdf(text) } });
}

// An issue ronin made for a task.
function isTaskChild(n: JiraIssueNode): boolean {
  return n.properties?.ronin?.key?.startsWith('task:') ?? false;
}

const epicKey = (work: ParentNode) => `epic:${work.id}`;

// An epic ronin made for a work's parts.
export const isMadeEpic = (n: JiraIssueNode): boolean => n.properties?.ronin?.key?.startsWith('epic:') ?? false;

// The epic ronin made for the work, found by its key.
async function madeEpic(core: JiraSubWorksCore, work: ParentNode, epicType: string): Promise<string | undefined> {
  const mine = await issuesOf(core, `project = ${quoted(core.project)} AND issuetype = ${quoted(epicType)} AND reporter = currentUser() ORDER BY created DESC`);

  return mine.find((n) => n.properties?.ronin?.key === epicKey(work))?.key;
}

// The epic made now; the work's issue goes in it unless it's in another.
async function makeEpic(core: JiraSubWorksCore, work: ParentNode, epicType: string): Promise<string> {
  const epic = await create(core, work.fields.summary, `Las partes de ${work.key}.`, epicKey(work), { issuetype: { id: epicType } });
  if (!work.fields.parent) await core.client.request('PUT', `/rest/api/3/issue/${work.id}`, { fields: { parent: { key: epic.key } } });

  return epic.key;
}

const assigneeOf = (who: IdentityRef | undefined) => (who ? { assignee: { accountId: who.id } } : {});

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
