import type { ExternalRef, IdentityRef } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { ClosedReason, TaskView } from '../contract/issues.js';
import { createAssigned, hasSubWorks, staysWhole, subWorkKey, type SubWorkRef } from '../contract/sub-works.js';
import { keptMarker, markerOf, withMarker } from '../github/shared.js';
import type { LinearClient } from './client.js';
import { ISSUE_FIELDS, Q, type LinearIssueNode } from './queries.js';

// A work's tasks as sub-issues of its Linear issue (#1002): each one made
// once by its task's key (the marker at the end of its description), with
// the issue as its parent, in the team and in the issue's project (a
// spec's, #1141); its title and detail follow the
// task, with the sub-issues it needs and its change. Merged, it closes as
// done; a sub-issue of a task that's gone closes as canceled. One a person
// closed stays closed. A single task has none: it's the issue itself.

export interface LinearSubWorksCore {
  readonly connectionId: string;
  close(ref: ExternalRef, reason: ClosedReason, as: null): Promise<boolean>;
}

const CHILDREN = `query RoninChildren($id: String!) { issue(id: $id) { id project { id } children(first: 100) { nodes { ${ISSUE_FIELDS} } } } }`;

const OPEN_TYPES = new Set(['triage', 'backlog', 'unstarted', 'started']);

// Without the detail of every task, nothing: Linear doesn't show them.
export async function reflectLinearSubWorks(
  core: LinearSubWorksCore,
  team: { client: LinearClient; teamId: string },
  parent: ExternalRef,
  tasks: TaskView[],
  assignee?: IdentityRef,
): Promise<SubWorkRef[]> {
  if (!hasSubWorks(tasks)) return [];

  const data = await childrenOf(team.client, parent);
  const children = data.issue?.children.nodes ?? [];
  if (staysWhole(tasks, children.some(isTaskChild))) return [];

  const parentId = data.issue?.id ?? parent.id;
  const projectId = data.issue?.project?.id;
  const identifiers = new Map<number, string>();
  const made: SubWorkRef[] = [];
  const refOf = (n: LinearIssueNode): ExternalRef => ({ connectionId: core.connectionId, kind: 'work', id: n.id, url: n.url });

  for (const task of [...tasks].sort((a, b) => a.position - b.position)) {
    const marker = markerOf(subWorkKey(task));
    const body = bodyOf(task, identifiers);
    let child = children.find((c) => (c.description ?? '').includes(marker));
    if (!child) {
      const input = { teamId: team.teamId, parentId, ...(projectId ? { projectId } : {}), title: task.title, description: withMarker(body, marker) };
      const created = await createAssigned(assignee, (who) =>
        team.client.request<{ issueCreate: { issue: LinearIssueNode } }>('RoninCreate', Q.create, {
          input: { ...input, ...(who ? { assigneeId: who.id } : {}) },
        }),
      );
      child = created.issueCreate.issue;
    }
    identifiers.set(task.position, child.identifier);
    made.push({ task: task.key!, ref: refOf(child), key: child.identifier });

    const next = keptMarker(child.description ?? '', body);
    if (child.title !== task.title || next !== (child.description ?? ''))
      await team.client.request('RoninUpdate', Q.update, { id: child.id, input: { title: task.title, description: next } });
    if (task.state === 'merged' && OPEN_TYPES.has(child.state.type)) await core.close(refOf(child), 'completed', null);
  }

  const markers = new Set(tasks.map((t) => markerOf(subWorkKey(t))));
  const gone = children.filter((c) => OPEN_TYPES.has(c.state.type) && isTaskChild(c) && ![...markers].some((m) => (c.description ?? '').includes(m)));
  for (const child of gone) await core.close(refOf(child), 'not_planned', null);

  return made;
}

// An issue's sub-issues, the oldest first (#1124): what the chat reads of a parent issue.
export async function linearChildren(client: LinearClient, parent: ExternalRef): Promise<LinearIssueNode[]> {
  const data = await childrenOf(client, parent);
  if (!data.issue) throw new IntegrationError('not_found', `Linear: no hay un issue ${parent.id}`);

  return [...data.issue.children.nodes].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function childrenOf(client: LinearClient, parent: ExternalRef) {
  return client.request<{ issue: { id: string; project?: { id: string } | null; children: { nodes: LinearIssueNode[] } } | null }>('RoninChildren', CHILDREN, {
    id: parent.id,
  });
}

// A sub-issue ronin made for a task: its marker's key starts with task:.
function isTaskChild(n: LinearIssueNode): boolean {
  return /<!-- ronin:key=task%3A[^\s]+ -->/.test(n.description ?? '');
}

function bodyOf(task: TaskView, identifiers: Map<number, string>): string {
  const needs = (task.dependsOn ?? []).flatMap((n) => identifiers.get(n) ?? []);

  return [task.body ?? '', ...(needs.length ? [`Depende de ${needs.join(', ')}.`] : []), ...(task.change ? [`Cambio: ${task.change}`] : [])].join('\n\n');
}
