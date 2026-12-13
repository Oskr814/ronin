// The labels ronin puts on GitHub's issues and PRs (config.ts reexports them).

export const LABEL_MANAGED = 'ronin';
export const LABEL_STATES = {
  ready: 'ronin:ready',
  'in-progress': 'ronin:in-progress',
  blocked: 'ronin:blocked',
  done: 'ronin:done',
} as const;

// Applied to every issue delegated to ronin (discoverDelegatedIssues in
// tick.ts, and the dashboard's Delegar a ronin), as opposed to a spec PR's
// mirror tracking issue — lets agentTaskFor tell the two apart without
// depending on a label a human may or may not have set.
export const LABEL_DIRECT_ISSUE = 'ronin:issue-fix';

// Opt-in: without it, the planner only starts a slice's PR once the issue
// has no open PR at all (sequential). Applied by hand by a human on the
// tracking issue — the runner never adds it itself.
export const LABEL_STACK_PRS = 'ronin:stack-prs';

// On a PR: merge it as soon as it's approved and green — see auto-merge.ts.
// Only the reflection of the model's (#970, domains/model/pr-flags.ts),
// turned on and off from the tablero: nothing reads it. The state labels
// above, on a spec's PR, are the same: the reflection of its spec_state.
export const LABEL_AUTO_MERGE = 'ronin:auto-merge';

// On an issue opened from the request portal (#114): an approved prototype
// ronin makes, or a request the dev team takes.
export const LABEL_PORTAL = 'ronin:portal';

export type SpecStatus = keyof typeof LABEL_STATES;
