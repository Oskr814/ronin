import type { IdentityRef } from '@platform/integrations/contract/common.js';
import type { TaskView } from '@platform/integrations/contract/issues.js';
import { staysWhole, subWorkKey, type SubWorkRef } from '@platform/integrations/contract/sub-works.js';
import type { FakeIssues } from '../issues.js';
import type { StoredWork } from './types.js';

// A work's tasks as its child works (#1002), in the fake tracker: what
// GitHub's sub-issues are. Each is made once by its task's key; its title
// and detail follow the task, merged it closes as done, and a child of a
// task that's gone closes as not planned. A single task has none.
export async function reflectSubWorks(fake: FakeIssues, parent: StoredWork, tasks: TaskView[], assignee?: IdentityRef): Promise<SubWorkRef[]> {
  if (
    staysWhole(
      tasks,
      fake.childrenOf(parent).some((c) => c.createdWith),
    )
  )
    return [];

  const made = new Map<number, string>();
  const refs: SubWorkRef[] = [];

  for (const task of [...tasks].sort((a, b) => a.position - b.position)) {
    const created = await fake.create(
      { title: task.title, body: '', project: { repo: parent.project ?? '' }, ...(assignee ? { assignee } : {}) },
      subWorkKey(task),
    );
    const child = fake.find(created.ref);
    made.set(task.position, child.key);
    refs.push({ task: task.key!, ref: created.ref, key: child.key });
    const body = bodyOf(task, made);
    if (child.parent !== parent.id || child.title !== task.title || child.body !== body)
      fake.touch(child, () => Object.assign(child, { parent: parent.id, title: task.title, body }));
    if (task.state === 'merged') await fake.close(created.ref, 'completed', null);
  }

  const keys = new Set(tasks.map(subWorkKey));
  for (const gone of fake.childrenOf(parent).filter((c) => c.createdWith && !keys.has(c.createdWith))) await fake.close(fake.refOf(gone), 'not_planned', null);

  return refs;
}

function bodyOf(task: TaskView, made: Map<number, string>): string {
  const needs = (task.dependsOn ?? []).flatMap((n) => made.get(n) ?? []);

  return [task.body ?? '', ...(needs.length ? [`Depende de ${needs.join(', ')}.`] : []), ...(task.change ? [`Cambio: ${task.change}`] : [])].join('\n\n');
}
