import type { IdempotencyKey } from '@platform/integrations/contract/common.js';
import type { ExternalWork, NewWork, TaskView } from '@platform/integrations/contract/issues.js';
import { staysWhole, subWorkKey, type SubWorkRef } from '@platform/integrations/contract/sub-works.js';
import type { GithubClient } from '../client.js';
import { keptMarker, markerOf, type Repo, type RestIssue } from '../shared.js';

// A work's tasks as sub-issues of its issue (#1002): each one made once by
// its task's key (the hidden marker in its description), its title and
// detail following the task, with the sub-issues it needs and its pull
// request. Merged, it closes as done; a sub-issue of a task that's gone
// closes as not planned. One a person closed stays closed. A single task
// has none: it's the issue itself.

export interface SubWorksCore {
  readonly client: GithubClient;
  readonly connectionId: string;
  create(work: NewWork, key: IdempotencyKey): Promise<ExternalWork>;
  readIssue(repo: Repo, number: number): Promise<RestIssue>;
}

export async function reflectSubIssues(
  core: SubWorksCore,
  repo: Repo,
  parent: number,
  tasks: TaskView[],
  changeLink: (key: string) => string,
): Promise<SubWorkRef[]> {
  const path = `/repos/${repo.fullName}/issues`;
  const children = await core.client.paginate<RestIssue>(`${path}/${parent}/sub_issues`);
  if (staysWhole(tasks, children.some(taskMarker))) return [];

  const numbers = new Map<number, number>();
  const made: SubWorkRef[] = [];

  for (const task of [...tasks].sort((a, b) => a.position - b.position)) {
    const key = subWorkKey(task);
    const body = bodyOf(task, numbers, changeLink);
    let child = children.find((c) => (c.body ?? '').includes(markerOf(key)));
    if (!child) {
      // Made once by its key: one made before it could be attached is found again.
      const made = await core.create({ title: task.title, body, project: { repo: repo.fullName } }, key);
      child = await core.readIssue(repo, Number(made.ref.id.split('#').pop()));
      await core.client.rest('POST', `${path}/${parent}/sub_issues`, { sub_issue_id: child.id });
    }
    numbers.set(task.position, child.number);
    const id = `${repo.fullName}#${child.number}`;
    made.push({ task: task.key!, ref: { connectionId: core.connectionId, kind: 'work', id, url: child.html_url }, key: id });

    const next = keptMarker(child.body ?? '', body);
    const closes = task.state === 'merged' && child.state === 'open';
    if (child.title === task.title && next === (child.body ?? '') && !closes) continue;

    await core.client.rest('PATCH', `${path}/${child.number}`, {
      title: task.title,
      body: next,
      ...(closes ? { state: 'closed', state_reason: 'completed' } : {}),
    });
  }

  const markers = new Set(tasks.map((t) => markerOf(subWorkKey(t))));
  for (const gone of children.filter((c) => c.state === 'open' && taskMarker(c) && !markers.has(taskMarker(c)!))) {
    await core.client.rest('PATCH', `${path}/${gone.number}`, { state: 'closed', state_reason: 'not_planned' });
  }

  return made;
}

// The marker of a sub-issue ronin made for a task, if it's one.
function taskMarker(issue: RestIssue): string | null {
  return /<!-- ronin:key=task%3A[^\s]+ -->/.exec(issue.body ?? '')?.[0] ?? null;
}

function bodyOf(task: TaskView, numbers: Map<number, number>, changeLink: (key: string) => string): string {
  const needs = (task.dependsOn ?? []).flatMap((n) => (numbers.has(n) ? [`#${numbers.get(n)}`] : []));

  return [
    task.body ?? '',
    ...(needs.length ? [`Depende de ${needs.join(', ')}.`] : []),
    ...(task.change ? [`Pull request: ${changeLink(task.change)}`] : []),
  ].join('\n\n');
}
