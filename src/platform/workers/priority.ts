// What goes first when work competes for the same slots (#508): when an
// account's quota comes back and everything that waited wants to start at
// once, and any time the slots are contended. One table, applied to both
// orders there are: the tick's pool (tick.ts sorts its jobs by it before
// runJobs) and the turns for a repo's slots across processes (withSlots,
// locks-db.ts: higher first, then first come first served; one waiting
// more than OVERDUE_HOURS goes ahead of any).
//
// Not a scheduler: how many run at once is still the repo's concurrency and
// each kind's cap, so a quota coming back starts at most that many.

export const PRIORITY = {
  // A person is waiting on ronin's answer: a review on its PR to attend,
  // comments or a mention, the internal review a PR needs before a person
  // decides on it, the conversation of a spec, a portal request, a
  // presentation being read.
  person: 40,
  // Someone else's PR waiting for its review. A person waits on it too, so
  // it goes ahead of ronin's own new work: otherwise a burst of slices could
  // hold every teammate's PR for hours. Behind direct answers, since it's
  // the heaviest run on the quota and doesn't unblock anything of ronin's.
  review: 30,
  // New work and work in flight that nobody is waiting on right now: a new
  // slice, a plan, fixing failing checks, a /spike or /spec, a meeting's notes.
  work: 20,
  // Background: exploration, Novedades.
  background: 10,
  // A CI job ronin runs as runner (#474): when it fails, it's sent again.
  ci: -1,
} as const;

export type PriorityLevel = keyof typeof PRIORITY;

// Each kind of job, by the name it takes a slot with (withSlots) and runs in
// the tick's pool with (runJobs). 'issue' is the whole pipeline of an issue
// and depends on what it's about to do: issueJobPriority below.
const BY_KIND: Record<string, PriorityLevel> = {
  // A command or a mention someone just wrote; these answer without an
  // agent, or hand it to one (tick.ts's NO_SLOT_KINDS), so they never wait.
  'pr-commands': 'person',
  'idle-commands': 'person',
  'fix-comments-external': 'person',
  'thread-reply-external': 'person',
  'revise-spec': 'person',
  'portal-request': 'person',
  'present-pr': 'person',
  'present-answer': 'person',
  'external-review': 'review',
  issue: 'work',
  spike: 'work',
  spec: 'work',
  'meeting-read': 'work',
  'prototype-launch': 'work',
  update: 'background',
  'explore-launch': 'background',
  'exploration-pr': 'background',
  ci: 'ci',
};

// A kind not in the table counts as work.
export function priorityOf(kind: string): number {
  return PRIORITY[BY_KIND[kind] ?? 'work'];
}

// An issue's pipeline attends a person when one of its PRs waits on ronin
// for that: changes requested to address, or the bottom one green, which
// is where its internal review runs and where a person decides on it. A
// mention found inside it can't be known before running; it still goes as
// the issue goes.
export function issueJobPriority(prs: Array<{ reviewDecision: string; checksPassing: boolean; checksPending: boolean }>): number {
  const attends = prs.some((pr) => pr.reviewDecision === 'CHANGES_REQUESTED' || (pr.checksPassing && !pr.checksPending));
  return PRIORITY[attends ? 'person' : 'work'];
}

// The jobs in the order they should start: by priority, the higher first,
// and otherwise as they came (a stable sort).
export function byPriority<T extends { kind: string; priority?: number }>(jobs: T[]): T[] {
  const of = (job: T) => job.priority ?? priorityOf(job.kind);
  return jobs
    .map((job, i) => ({ job, i }))
    .sort((a, b) => of(b.job) - of(a.job) || a.i - b.i)
    .map(({ job }) => job);
}
