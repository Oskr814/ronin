import type { ActionInput, RunScope } from '../actions/catalog.js';
import type { RunApp, RunComment, RunConfirm, RunKnowledge, RunOpenChange, RunOpenIssue, RunServices, RunPropose, RunTasks } from '../actions/executors.js';
import type { RunStage } from '../actions/stage.js';
import type { AgentUser } from './agent-user.js';
import type { RunStep } from './run-record.js';

// What a feature hands agent-task.ts to run: where it runs, its prompt and
// what the run may do.

// Where a run happens.
export type TaskCheckout =
  // A ronin worktree on the task's branch, created from baseBranch when the
  // branch doesn't exist yet (worktree.ts's ensureWorktree).
  | { kind: 'branch'; baseBranch?: string }
  // A checkout the caller already set up and owns, or a function that
  // brings one up to date and returns it.
  | { kind: 'dir'; dir: string | (() => Promise<string>) }
  // The head of a PR someone else opened, by SHA, never by branch name: a
  // fork's head branch may not exist in this repo at all (or may collide
  // with a local ref, including the primary worktree's own `main`), and a
  // re-review must always see the PR's current head — see final review
  // Fix 1. Its code is untrusted, so the run strips the project config
  // Claude Code would load from it, and the checkout goes once it ends.
  // `dir`: a clone of its own, apart from the one a review of the same PR
  // uses at the same time (agent's user only).
  // `staged`: a change of ronin's that isn't published yet, whose commits
  // the dashboard shows while it's reviewed (#1345, run-changes.ts).
  | { kind: 'untrusted-pr-head'; prNumber: number; sha: string; dir?: string; staged?: boolean }
  // The branch of an open, same-repo PR, detached: a person's branch is
  // routinely checked out in the primary worktree at the same time (the
  // human who asked is often the one actively developing it there), and a
  // plain branch checkout would collide with that, same class of failure as
  // the fork case above — see ensureTrustedFixWorktree. ronin's own PRs use
  // it too when they work through actions (#257): the run only amends and
  // pushes what the PR already has. Removed once it ends.
  | { kind: 'pr-branch' };

// A subagent the run can launch, in `claude --agents` format.
export interface AgentDefinition {
  description: string;
  prompt: string;
  tools: string[];
  model?: string;
}

// How a run may push (RunScope's push), as the task says it: the base of
// its own branch by name, resolved when the run starts.
export type PushRule = { mode: 'amend' } | { mode: 'fast-forward' } | { mode: 'branch'; baseRef: string };

export interface PreparedTask {
  // The branch the task works on; for a checkout that isn't a ronin
  // worktree of its own, only a label for the log.
  branch: string;
  prompt: string;
  checkout: TaskCheckout;
  // How the log, the run record and the runner name the run when it isn't
  // the task's issue or PR: "pedido P-3", "app backoffice".
  label?: string;
  tag?: string | number;
  // Written to `path` for `claude --agents`, and removed after the run.
  agents?: { path: string; definitions: Record<string, AgentDefinition> };
  mcpConfigFile?: string;
  // A run that works through ronin's actions and skills (#257): what it may
  // do — the commit it starts from is the checkout's HEAD, taken once the
  // checkout exists. It reaches the actions with `ronin-act`.
  actions?: Omit<RunScope, 'startSha' | 'push'> & { push?: PushRule };
  // What the services.* actions run (domains/runtime/services.ts):
  // made once the checkout exists, closed when the run ends.
  services?: (checkoutDir: string, owner: AgentUser | null) => RunServices;
  // The app the run works on, which the task already brought up: what
  // app.exec runs in.
  app?: RunApp;
  // The folder of the app the run is about (ronin.app.json's `path`): its
  // guidelines go first (#739).
  appPath?: string;
  // The bitácora the knowledge.* actions read and write (#442).
  knowledge?: RunKnowledge;
  // Where the plan's slices go (tasks.set).
  tasks?: RunTasks;
  // Where the work's technical proposal goes (work.propose, #839).
  propose?: RunPropose;
  // Where a review's confirmed findings go before it ends (finding.confirm, #1470).
  confirm?: RunConfirm;
  // How the PR of a work's task opens (pr.create).
  openChange?: RunOpenChange;
  // Instead, what git.push and pr.create leave for ronin to publish (#1220).
  stage?: RunStage;
  // How a comment on the work's issue goes out, when it isn't one of the
  // repo's on GitHub (issue.comment, #501 B6a).
  comment?: RunComment;
  // How an issue it opens is handed to ronin when ronin can't be assigned
  // it (a GitHub App, #610): delegated in the model (issue.create).
  openIssue?: RunOpenIssue;
  // A run that only reads and leaves its result in files (#257): sealed,
  // as the agent's user, with the read token, writing only in outputDir —
  // which it gets for the run, with whatever ronin put there for it to
  // read, and which ronin takes back before the task reads it (reclaimOutput).
  sealed?: { outputDir: string };
  // It only needs the repo at its commit and what's in its output directory,
  // or its actions: it may run on another machine (#1340, remote-run.ts).
  remote?: boolean;
  // How long it may take, when it's less than any other run (#1146): someone waits on it.
  maxDurationMs?: number;
  // What the agent would read with `gh`, for a machine where it has none.
  withoutGithub?: () => Promise<string>;
  // A conversation's run (#841): it resumes the agent's session `resume`
  // (null: a new one), kept in `dir`, and `onSession` is told the session it
  // ends with, for the next run to resume. Its checkout has to be the same
  // path every time: the agent keeps its sessions by the folder it ran in.
  // `fork`: it goes on from a copy of the session, which stays as it was.
  // `interrupted`: the run before was cut (quota, time, #950) and left its
  // work in the checkout; this one is told to go on with it. A run that is
  // cut tells `onSession` its session too.
  conversation?: { resume: string | null; fork?: boolean; interrupted?: boolean; dir: string; onSession: (id: string) => Promise<void> };
  // In a workshop: it goes on from a copy of its session, which stays as
  // the runs before left it (a presentation of what they wrote, #1220).
  forkSession?: boolean;
}

export interface AgentTask {
  // Picks the model and effort (config.ts's agentModelFor) and names the run
  // in the metrics and the dashboard.
  type: string;
  issueNumber?: number;
  prNumber?: number;
  // The work it's for, in the model, and its key (ENG-12): on any tracker
  // (#501, B6b), also when it has no issue on GitHub.
  workId?: string;
  workKey?: string;
  requestNumber?: number;
  meetingNumber?: number;
  sliceIndex?: number;
  sliceTitle?: string;
  // Builds the prompt and says where it runs; called once, first thing.
  prepare(): Promise<PreparedTask>;
  // Told the run's id once its record exists, for whoever shows its transcript.
  onRun?(runId: string): Promise<void>;
  // Each step of its agent, as it takes it.
  onStep?(step: RunStep): void;
  // Told what the run reported with result.report, once it ended well: a
  // slice that stopped keeps it in its block (#1189).
  onReport?(report: ActionInput<'result.report'>): Promise<void> | void;
}
