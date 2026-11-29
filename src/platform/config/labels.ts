// The labels ronin puts on GitHub's issues and PRs (config.ts reexports them).

export const LABEL_MANAGED = 'ronin';
export const LABEL_STATES = {
  ready: 'ronin:ready',
  'in-progress': 'ronin:in-progress',
  blocked: 'ronin:blocked',
  done: 'ronin:done',
} as const;

// Applied by discoverAssignedIssues (tick.ts) to every issue picked up via
// direct assignment (as opposed to a spec PR's mirror tracking issue) — lets
// agentTaskFor tell the two apart without depending on a label a human may or
// may not have set. See docs/superpowers/specs/2026-07-28-bug-issue-intake-design.md
// (original design, since generalized from bug-only intake to any assigned issue).
export const LABEL_DIRECT_ISSUE = 'ronin:issue-fix';

// Opt-in: without it, the planner only starts a slice's PR once the issue
// has no open PR at all (sequential). Applied by hand by a human on the
// tracking issue — the runner never adds it itself.
export const LABEL_STACK_PRS = 'ronin:stack-prs';

// On a PR: merge it as soon as it's approved and green — see auto-merge.ts.
// `/auto-merge` puts it on, `/auto-merge off` takes it off, and a human can
// set it by hand; the label itself is the state.
export const LABEL_AUTO_MERGE = 'ronin:auto-merge';

// On an issue opened from the request portal (#114): an approved prototype
// ronin makes, or a request the dev team takes.
export const LABEL_PORTAL = 'ronin:portal';

export type SpecStatus = keyof typeof LABEL_STATES;
