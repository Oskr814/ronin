import type { ExternalRef } from './common.js';
import type { TaskView } from './issues.js';

// A work's tasks as child works (#1002, the issues contract's reflectTasks).

// Whether they're child works: every task with its detail. A spec planned
// before #1002, or a direct issue's one task, shows as it did.
export function hasSubWorks(tasks: TaskView[]): boolean {
  return tasks.length > 0 && tasks.every((t) => typeof t.body === 'string' && t.key !== undefined);
}

// A plan with a single task is the work itself: no child work is made for
// it, nor an epic to hold it. One whose tasks already have theirs (made
// before, or a plan cut down to one) keeps following them.
export function staysWhole(tasks: TaskView[], hasChildren: boolean): boolean {
  return tasks.length === 1 && !hasChildren;
}

// A task's child work, as reflectTasks made or found it: what ronin keeps
// of it (external_refs), so the dashboard opens it. `task` is the task's
// key (TaskView.key); `key`, the child's as people read it (#122, ENG-42).
export interface SubWorkRef {
  task: string;
  ref: ExternalRef;
  key: string;
}

// The key a task's child work is made once by.
export function subWorkKey(task: TaskView): string {
  return `task:${task.key ?? task.position}`;
}
