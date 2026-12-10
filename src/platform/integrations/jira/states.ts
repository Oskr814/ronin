import type { WorkState } from '@platform/db/schema.js';
import type { JiraStatus, JiraTransition } from './types.js';

// How ronin's state moves JIRA's (#501). A project names its statuses as it
// likes, in its language, but each one is of one of JIRA's three
// categories (to do, in progress, done), and moving goes through the
// transitions the workflow offers from the current status:
//   new, ready → a status to do (stays if it already is)
//   in progress → in progress, not the one for review
//   in review → an in-progress status with "review" or "revisión" in its
//               name, if the workflow reaches one; if not, as in progress
//   done → done, not a canceled one
//   discarded → a done status with "cancel", "descart", "won't"… in its
//               name; if the project has none (a team-managed one has only
//               «Done»), done with the discarded label
// No transition to any of them: no_transition.

const REVIEW = /review|revisi/i;
const CANCELED = /cancel|descart|rechaz|won.?t|no se har|duplicad|duplicate|declin/i;

export const isReview = (s: JiraStatus) => s.statusCategory.key === 'indeterminate' && REVIEW.test(s.name);
export const isCanceled = (s: JiraStatus) => s.statusCategory.key === 'done' && CANCELED.test(s.name);

// Whether the status is already where `state` wants it. In review, an
// in-progress status counts when the workflow has no way to one for review.
export function fits(state: WorkState, status: JiraStatus, reviewReachable = true): boolean {
  const category = status.statusCategory.key;
  switch (state) {
    case 'new':
    case 'ready':
      return category === 'new';
    case 'in_progress':
      return category === 'indeterminate' && !isReview(status);
    case 'in_review':
      return isReview(status) || (category === 'indeterminate' && !reviewReachable);
    case 'done':
      return category === 'done' && !isCanceled(status);
    case 'discarded':
      return category === 'done';
  }
}

// The transition that takes it there, the best one first: null if none does.
export function transitionFor(state: WorkState, transitions: JiraTransition[]): JiraTransition | null {
  const to = (pred: (s: JiraStatus) => boolean) => transitions.find((t) => pred(t.to)) ?? null;
  const progress = (s: JiraStatus) => s.statusCategory.key === 'indeterminate' && !isReview(s);

  switch (state) {
    case 'new':
    case 'ready':
      return to((s) => s.statusCategory.key === 'new');
    case 'in_progress':
      return to(progress);
    case 'in_review':
      return to(isReview) ?? to(progress);
    case 'done':
      return to((s) => s.statusCategory.key === 'done' && !isCanceled(s));
    case 'discarded':
      return to(isCanceled) ?? to((s) => s.statusCategory.key === 'done');
  }
}

const RANK = { new: 0, indeterminate: 1, done: 2 } as const;

// The next status for a work whose linked pull request merged (#945): the
// first transition the workflow offers forward, in JIRA's order. Forward is
// to a later category (to do → in progress → done) or, from an in-progress
// status that isn't for review, to one that is. Never to a canceled one.
// null when nothing goes forward: it's done already, or the workflow
// doesn't reach further from here.
export function nextTransition(status: JiraStatus, transitions: JiraTransition[]): JiraTransition | null {
  const from = RANK[status.statusCategory.key];
  const forward = (to: JiraStatus) => {
    const rank = RANK[to.statusCategory.key];
    if (isCanceled(to) || to.id === status.id) return false;

    return rank > from || (rank === 1 && from === 1 && isReview(to) && !isReview(status));
  };

  return transitions.find((t) => forward(t.to)) ?? null;
}
