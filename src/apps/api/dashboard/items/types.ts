import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { LinearRef } from '@platform/linear/linear.js';
import type { PrQuestion } from '@platform/integrations/contract/change-body.js';
import type { ClosedWorkView } from '@domains/model/resume.js';
import type { StuckWrites, WorkPause } from '@domains/model/types.js';
import type { PreviewUser, PreviewData, PreviewTimings, PreviewCheck, PreviewCrash } from '@domains/previews/types.js';
import type { SpecView } from '@domains/spec/types.js';
import type { BlockRecord } from '@platform/state/local-state.js';
import type { Slice } from '@platform/integrations/github/checklist.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export type ActionId =
  | 'resolve-conflicts'
  | 'preview'
  // What's asked of the data of a preview up (#1073).
  | 'preview-data'
  | 'preview-stop'
  | 'auto-merge-on'
  | 'auto-merge-off'
  | 'unblock'
  | 'assign'
  | 'spike'
  | 'spec'
  | 'prototype'
  | 'explore'
  | 'close-issue'
  | 'finish-work'
  | 'discard-work'
  | 'pause-work'
  | 'cancel-run'
  | 'resume-work'
  | 'rerun-checks'
  | 'internal-review'
  | 'retry-writes'
  | 'discard-writes'
  | 'live-edit'
  // Reads the item's issue and pull request again from where they are (#1293).
  | 'refresh'
  | 'link-pr'
  | 'replace-pr'
  | 'unlink-pr'
  // What a person decides on a pull request (actions/decide.ts).
  | 'approve'
  | 'approve-spec'
  | 'request-changes'
  | 'merge'
  | 'close-pr'
  // A review asked of someone (#1146): only in the chat.
  | 'ask-review'
  // Out of review and back (#1198), and its text, which only the chat changes; the issue's too.
  | 'to-draft'
  | 'to-ready'
  | 'edit-pr'
  | 'edit-issue'
  | 'resolve-thread'
  | 'reply-comment'
  // The box under the issue's or PR's conversation (#959): a comment as the person.
  | 'comment'
  // Findings on a PR's code (#1149, part 3): only the chat asks for them, no button.
  | 'analyze'
  // The answer to a question marks the code (#1149, part 5): offered to the chat only.
  | 'mark'
  // The variables its preview lacks (#1162): the chat asks for them on a card, by name.
  | 'preview-vars'
  // The last change not sent yet, undone (#1146): in the chat, as Archivos does.
  | 'undo-change'
  | 'part-change'
  // The parts of the work's plan (#1241): only the chat asks for them.
  | 'plan-edit-part'
  | 'plan-add-part'
  | 'plan-remove-part'
  | 'plan-read'
  // Deciding a person's request, and writing to them (#1467): in its page's chat.
  | 'request-propose'
  | 'request-decide'
  | 'request-message';

export interface ActionView {
  id: ActionId;
  label: string;
  // Where the page draws it: next to the title, in its Acciones menu, on
  // each thread, the box under the conversation (Comentar) or the chip of its
  // state (#1198). `chat`: nowhere, only the chat asks for it.
  place: 'head' | 'menu' | 'thread' | 'composer' | 'state' | 'chat';
  // Asked in the chat, it waits for the person to confirm it on a card (#1081).
  confirm: boolean;
  // How it's written on GitHub, to recognize it.
  command: string;
  help: string;
  // The issue or PR it acts on and comments on: an issue's actions on its PR
  // go to the PR. None for what's done to a work of another tracker (B5c),
  // which has no number.
  target?: number;
  // Whether it takes words: what to prepare for a preview, the answer that unblocks an issue.
  text?: { required: boolean; label: string; placeholder: string };
  // On a GitHub issue outside the tracker (#1294): what's written isn't left on it as a comment.
  noComment?: true;
  // The app it runs on, one of the repo's ronin.app.json: `{app}` in the preview stands for it.
  apps?: string[];
  // The repo it's done in, when there's a choice: an issue of another
  // tracker whose workspace has several (#699). `repo`, its project's, to
  // start with; without it, the person picks.
  repos?: string[];
  repo?: string;
  // The one picked to start with, and why, next to it in the list: for a
  // preview, the one up now or the only app the PR changes.
  app?: string;
  appNote?: string;
  // For Vincular un pull request (#945): the repo's open pull requests that
  // aren't any issue's yet, to pick one.
  prs?: Array<{ number: number; title: string; branch: string; author: string; draft: boolean }>;
  // For Reemplazar and Desvincular (#956): the issue's pull requests linked
  // by hand, to pick which (a merged one has no title: it isn't read).
  linked?: Array<{ number: number; title: string; branch: string; author: string; draft: boolean }>;
  // Levantar with the preview up (#1073): it starts over, with a new base
  // and data. `current`: it's on the last commit, so there's nothing to
  // bring up to date.
  rebuilds?: { current: boolean };
  // Cancelar la corrida (#1192): the runs it cuts, so each one's page offers it.
  runs?: string[];
  // Delegar on one whose work had ended (#1423): it's taken up again.
  // `onChange`, with the pull request it left open.
  resumes?: { onChange: boolean };
  // The one that fits what the item is waiting for.
  primary?: boolean;
  // The comment that will be left, shown before it's sent; with text, `…` stands for it.
  preview: string;
  // Asked straight to ronin, without a comment on GitHub (#446).
  direct?: boolean;
  // Asked by a route of its own (#772): a spec's conversation (POST
  // /api/spec), its pull request, or approving one of the specs git (#1141).
  opens?: 'spec' | 'spec-approve';
}

// An action before the list says where it goes and whether the chat asks
// first (actions/list.ts); and as it's written, without the comment it leaves.
export type ListedAction = Omit<ActionView, 'place' | 'confirm'>;
export type ActionDraft = Omit<ListedAction, 'preview'>;

// Whether a PR's page offers the decisions: open and not a draft, whoever opened it —
// but for a spec, which an older one may still be: approving it is what
// starts it, and ronin takes it out of draft then.
// Starts the run that takes a PR's mentions now (apps/api/routes.ts hands it the job queue).
// `flows`: which of the run's flows, the issues' by default.
export type Wake = (repo: string, resources: string[], flows?: string[]) => Promise<void>;

// An issue's or a PR's half of an item's page (#85), as the dashboard
// draws it: its body and its general comments, oldest first. A PR adds its
// branches, whether it merges cleanly, its reviews and its review threads.
// The page's own shape, whatever integration it's read from (#970).
export interface Discussion {
  number: number;
  title: string;
  body: string;
  author: string;
  // A PR's: its author's account, to tell whether it's the person's own.
  authorRef?: IdentityRef | null;
  // Empty when the integration doesn't say.
  createdAt: string;
  url: string;
  state: string;
  // A GitHub issue of a workspace on Linear or JIRA (#1294): shown, and nobody writes on it from here.
  readOnly?: true;
  // An issue's: its state as its tracker names it, and who has it. Undefined in one read before they were kept.
  stateName?: string;
  assignee?: string | null;
  // A closed issue's: COMPLETED or NOT_PLANNED.
  stateReason?: string;
  // A PR's.
  isDraft?: boolean;
  // `id`: a PR's, what a reply goes to (#1080).
  comments: Array<{ author: string; body: string; createdAt: string; url: string; id?: string }>;
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  baseRefName?: string;
  headRefName?: string;
  // The repository's main branch, to tell a PR that goes to another one.
  mainBranch?: string;
  // Only the ones that say something: a body, or a decision.
  reviews?: Array<{ author: string; body: string; state: string; submittedAt: string; id?: string }>;
  threads?: Array<{
    path: string | null;
    // On the current head; null once the code under it changed (isOutdated).
    line: number | null;
    isResolved: boolean;
    isOutdated: boolean;
    url: string;
    comments: Array<{ author: string; body: string; createdAt: string; url: string }>;
  }>;
  // A PR's: the verdict, and where each reviewer stands.
  reviewDecision?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | '';
  decisions?: Array<{ author: string; state: 'APPROVED' | 'CHANGES_REQUESTED' }>;
  // A PR's: the paths it changes (the first 100), and how many there are.
  files?: string[];
  changedFiles?: number;
  // A PR's: ronin's auto-merge is on, from the model (service/context.ts).
  autoMerge?: boolean;
}

// An open PR as the sidebar lists it.
export interface OpenPr {
  number: number;
  title: string;
  url: string;
  author: string;
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | '';
  // `url`: only a web address (webUrl), when whoever publishes the check gives one.
  checks: Array<{ name: string; outcome: 'passed' | 'pending' | 'failed'; url?: string }>;
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  // Its head commit: what the internal review ran on, or failed on (#491).
  headRefOid?: string;
  // Its branch is in a fork, not in the repo (#1079).
  fork?: true;
}

export interface OpenIssue {
  number: number;
  title: string;
  url: string;
}

// How an issue or PR stands (#129): open (a PR maybe a draft), an issue
// closed as completed or not planned, a PR merged or closed without merging.
export type GithubState = 'open' | 'draft' | 'completed' | 'not_planned' | 'merged' | 'closed';

export type ItemRef = GithubItemRef | WorkItemRef;

export interface GithubItemRef {
  kind: 'issue' | 'pr';
  number: number;
  // The other half: an issue's moving PR, a slice PR's issue.
  issue?: number;
  pr?: number;
}

// A work of a tracker other than GitHub Issues (#501, B5b): its dashboard id
// (`<workspace>/ENG-12`), its key, its issue in the tracker, and its moving PR.
export interface WorkItemRef {
  kind: 'work';
  id: string;
  key: string;
  tracker: ExternalRef;
  pr?: number;
  // One the model doesn't have yet (#699): an open issue of the workspace's
  // tracker, its page offering to delegate it, in one of `repos`; `repo`,
  // the one it's known to be of, if any.
  pending?: { workspace: string; repos: string[]; repo?: string; closed?: boolean };
}

// A work of another tracker as its page shows it (#501, B5b): read by the
// issues contract, the last comments only.
export interface WorkDoc {
  // The tracker's name, as people say it: 'Linear'.
  tracker: string;
  key: string;
  title: string;
  body: string;
  url: string;
  status: 'open' | 'closed';
  // The tracker's name for its state: 'In Progress'.
  stateName: string;
  // Who has it in the tracker; undefined in one read before it was kept.
  assignee?: string | null;
  comments: Array<{ author: string; body: string; createdAt: string; url: string }>;
}

export interface ItemDetail {
  fetchedAt: string;
  issue?: Discussion;
  // In place of `issue`, a work of a tracker other than GitHub Issues.
  work?: WorkDoc;
  pr?: Discussion;
  // The issue's Linear issue, from the Linear bot's comment on it (#101).
  linear?: LinearRef;
  // The ones ronin left on the issue (#660), in its body (a spike) or in
  // the comment where it stopped to ask, with their suggested answers.
  issueQuestions?: PrQuestion[];
  // ronin's internal review didn't run on the PR's head (#491): the page
  // says so and offers asking for it again. Read apart (service.ts), not cached.
  internalReviewFailed?: boolean;
  // ronin's PR waits for its internal review on its head: its presentation
  // comes after it (#917), and Archivos says so. Read apart, like the above.
  internalReviewPending?: boolean;
  // The preview of its PR (#518): who to log in as and what was prepared to
  // try it. Read apart (service.ts), with the item, to whoever can see it:
  // never in the snapshot everyone gets.
  preview?: PreviewDetail;
  // Its tracker has it and ronin doesn't (#1292): its head offers Importar.
  importable?: boolean;
  // The pull requests of several issues that wait for someone to say whose
  // they are (#1292). Both read apart, from the model.
  unsurePrs?: Array<{ repo: string; number: number; title: string; url: string; issues: string[] }>;
  // Its work had ended (#1423): with its issue open again, its page offers Retomar.
  ended?: ClosedWorkView;
  // The writes about the issue or its PR that didn't go out (#501, §7):
  // the page says which and offers sending them again or discarding them.
  // Read apart (service.ts), from the model.
  stuckWrites?: StuckWrites[];
  error?: string;
}

export interface PreviewDetail {
  prNumber: number;
  // Its app stopped, with its data kept; without it, it's up.
  paused?: boolean;
  users: PreviewUser[];
  data?: PreviewData;
  // What followed /preview: what was asked to be prepared.
  args?: string;
  // How long its last bring-up, resume or update took, phase by phase.
  timings?: PreviewTimings;
  // What didn't work when it came up, and the services that went down since.
  check?: PreviewCheck;
  crashed?: PreviewCrash[];
}

// A PR's files as Archivos reads them: files-view.ts.
export type { PrFiles } from './files-view.js';

export interface PreviewView {
  prNumber: number;
  appName: string;
  url: string;
  startedAt?: string;
  expiresAt?: string;
  // Still making the PR's test data (preview.ts).
  preparing?: boolean;
  // The commit it's on, and a newer one of the PR it couldn't follow in
  // place, with why (#919): it's never brought up from scratch on its own.
  sha: string;
  held?: { sha: string; reason: string };
  // Paused (#898, part 4): its app stopped with its data kept, since `at`,
  // for its time (`ttl`), to make room for another (`limit`) or because
  // ronin restarted. /preview brings it back at the PR's head.
  paused?: { at: string; by: 'ttl' | 'limit' | 'restart' };
  // A live edit session on it (#752): its time doesn't run while it's open.
  live?: { id: string; owner: string; status: 'starting' | 'open' | 'finishing'; files: number };
  // What the last session that closed without finishing kept on a branch
  // apart, until its owner decides: why it closed, and when.
  kept?: { id: string; owner: string; branch: string; files: number; endedAt: string | null; reason: 'idle' | 'closed' | 'lost' | null; by: string | null };
}

export interface RepoGithub {
  repo: string;
  fetchedAt: string;
  // The specs being talked over (#772), read again on every call like the previews.
  specs?: SpecView[];
  // ronin's works of the repo, from the model (works.ts).
  issues: IssueView[];
  // Every open issue, ronin's included.
  openIssues: OpenIssue[];
  prs: OpenPr[];
  // The open issue each open PR belongs to, by PR number (linkPrs).
  prIssue: Record<number, number>;
  // How the latest closed issues and PRs closed, by number (#129).
  closed?: Record<number, GithubState>;
  // Their titles, and the PR that closed each issue: a closed issue's page
  // keeps its title, its PR and its files.
  closedTitles?: Record<number, string>;
  closedBy?: Record<number, number>;
  previews: PreviewView[];
  blocks: Record<string, BlockRecord>;
  error?: string;
  // Its first read is still on its way: only what ronin has of it.
  reading?: true;
}

// A slice's issue in the tracker (#1002): a sub-issue, or an issue of the
// work's epic. `id` is the dashboard's, the one its page opens by.
export interface SliceIssue {
  id: string;
  key: string;
  url: string;
  tracker: ExternalRef;
}

// A slice as the model has it: with its detail (#1002), the slices it needs
// (counted from 0) and its issue in the tracker, once ronin made it.
// `covers`: the spec's requirements it's for (#1355).
// `change`: how its pull request stands in the model, for when the host's last
// read doesn't know it yet.
// `staged`: its run's change, kept for ronin to publish (#1220): 'review'
// while it's still to be reviewed, 'publish' once it's ready to go out.
export type WorkSlice = Slice & {
  dependsOn?: number[];
  covers?: string[];
  issue?: SliceIssue;
  change?: { state: 'open' | 'merged' | 'closed'; draft: boolean };
  staged?: 'review' | 'publish';
};

// Why a delegated work's issue is unassigned in its tracker (#1371): nobody
// knows who its responsible is there, or the tracker didn't take them (`who`).
export interface UnassignedView {
  tracker: string;
  reason: 'unknown' | 'rejected';
  responsible?: { login: string | null; name: string };
  who?: string;
}

// A work as the sidebar lists it. `id` is the dashboard's: the key itself in
// GitHub Issues (owner/repo#552, so its URL and its runs stay as they were),
// the workspace and the key in any other tracker (`<workspace>/ENG-12`, as
// two workspaces can each have an ENG-12). `number` only when it's an issue
// of the repo itself, the one its runs and PRs name.
export interface IssueView {
  id: string;
  key: string;
  number?: number;
  title: string;
  url: string;
  // As the tracker shows it: in progress while ronin is on it or its PR is
  // in review, blocked while a person has to act; 'other' while it waits
  // to be taken.
  status: 'in-progress' | 'blocked' | 'other';
  // A person paused it (#973): the tick starts nothing of it until Reanudar.
  paused?: WorkPause;
  // Its issue has no assignee in the tracker (#1371).
  unassigned?: UnassignedView;
  // Delegated with others (#1146): the keys it waits for before it starts,
  // or none while their order is worked out.
  waits?: string[];
  // Why it's blocked, from the model's open block: what the dashboard shows
  // when the repo's state has no record of it.
  block?: { reason: string; url: string; at: string };
  slices: WorkSlice[];
  // Its PRs outside its slices, open or merged, the newest first: its
  // spec's (#772). A GitHub issue finds the open ones by «Closes #N» or its
  // branch (linkPrs); a work of another tracker, only here. Merged, its
  // page keeps it until a slice opens its own.
  prs?: number[];
  // The ones of the parts it no longer shows, from before it was taken up
  // again (#1423): its history and its chat, never the one its page opens on.
  past?: number[];
  // The ones someone linked by hand (#945), any number of them (#956):
  // open or merged, newest first, then the ones closed without merging,
  // with the one that replaced each. Its page offers to unlink or replace them.
  linked?: Array<{ number: number; url: string; state: 'open' | 'merged' | 'closed'; replacedBy?: number }>;
  // Its issue in the tracker, to read it and write to it by the contract.
  tracker?: ExternalRef;
  // Its id in the model: what its runs record (#501, B6b).
  workId?: string;
  // The agent connection chosen for it (#1137); without one, the workspace's.
  agent?: string;
  // In the model and nobody delegated it yet: the team's, like a portal
  // request's big one. Its page offers to delegate it.
  undelegated?: true;
}
