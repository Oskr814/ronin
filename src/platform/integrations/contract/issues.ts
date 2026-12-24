import type { PlannedWork, TrackerCycle } from './planned.js';
import type { TaskState, WorkState } from '@platform/db/schema.js';
import type { ProjectRef } from './code.js';
import type { WorkActivityRead } from './activity.js';
import type { ProjectsRead } from './projects.js';
import type { TrackerStatuses } from './states.js';
import type { Connection, Cursor, ExternalRef, IdempotencyKey, IdentityRef, Page, WriteAttempt } from './common.js';
import type { SubWorkRef } from './sub-works.js';

// The issues role (#501, §4): where the work lives. Linear, JIRA, GitHub
// Issues. ronin owns a work's state (§6) and the tracker reflects it.

// How the tracker shows a work's tasks (plan B's B3, #501): as sub-issues,
// as a checklist in its description (GitHub Issues), or not at all.
export type TasksShown = 'subtasks' | 'checklist' | 'none';

export interface IssuesCapabilities {
  // Unless 'none', reflectTasks exists.
  tasks: TasksShown;
  // Whether a work's tasks, when all of them have their detail (a plan's
  // slices, #1002), are child works of it: GitHub's sub-issues. With it,
  // reflectTasks exists too. Tasks without detail (a spec planned before,
  // a direct issue's one task) still show as `tasks` says.
  subWorks: boolean;
  // States of its own (In Review, QA…) instead of just open and closed.
  customStates: boolean;
  // Moving a state goes through transitions that depend on the current one
  // (JIRA): reflectState can fail with no_transition.
  transitions: boolean;
  webhooks: boolean;
  // A structured field from which works are proposed (§12): proposals exists.
  proposals: boolean;
  // Projects and cycles of its own (Linear's), which a meeting's proposals
  // use (#501, B7f): planning, createProject and setCycle exist, and a new
  // work can go in a project and a cycle.
  planning: boolean;
  // Whether createAs, commentAs and close write as the person `as` names,
  // with their own account (#970). Without it they write with the
  // connection's account whoever `as` is: a tracker where ronin has no
  // person's account to write with (Linear, JIRA: «Mis cuentas» only
  // connects GitHub), or a GitHub one built without people's tokens.
  personWrites: boolean;
}

// What the tracker plans work with (Linear's projects and cycles), and who
// can lead a project: what a meeting's notes are read against (#501, B7f).
export interface Planning {
  projects: Array<{ id: string; name: string; status: string; statusType: string; description?: string; lead?: string }>;
  // The current one and the next, oldest first.
  cycles: Array<{ id: string; number: number; name?: string; startsAt: string; endsAt: string; current: boolean }>;
  people: Array<{ id: string; name: string }>;
}

// A spec approved in ronin (#1141), for the tracker to group its work by:
// its title, a one-line summary, the link to its page in ronin and its
// Markdown files (spec.md, design.md), by their path in its folder.
export interface PlacedSpec {
  title: string;
  summary: string;
  link: string;
  files: Array<{ path: string; content: string }>;
}

export interface NewProject {
  name: string;
  // The one-line summary; `content`, its page.
  description: string;
  content: string;
  leadId?: string;
}

// How a work was closed: done, or without doing it.
export type ClosedReason = 'completed' | 'not_planned';

export interface ExternalWork {
  ref: ExternalRef;
  // What people call it: ENG-12, APP-482, owner/repo#552.
  key: string;
  title: string;
  body: string;
  status: 'open' | 'closed';
  // The tracker's own name for its state ('In Progress'; 'open' in GitHub).
  stateName: string;
  // Only when closed: done, or closed without doing it.
  closedReason: ClosedReason | null;
  assignee: IdentityRef | null;
  // Who opened it in the tracker; null when it doesn't say (a deleted account).
  author: IdentityRef | null;
  createdAt: Date;
  // Whether it shows as blocked: what ronin reflected, or what a person put
  // or took off by hand. Undefined where the tracker doesn't show a block
  // (GitHub Issues: ronin doesn't use its labels, #970).
  blocked?: boolean;
  url: string;
  updatedAt: Date;
}

// A closed work, with the change whose merge closed it: the key of the
// change in the code integration (owner/repo#N). null when it closed by
// hand, or the tracker can't tell.
export interface ClosedWork extends ExternalWork {
  closedBy: string | null;
}

// A comment on a work, as the tracker shows it (#501, B5b: the dashboard's
// page of a work).
export interface WorkComment {
  ref: ExternalRef;
  // Who wrote it, as the tracker names them: a GitHub login, a Linear
  // name. null when it doesn't say (a deleted account).
  author: string | null;
  body: string;
  createdAt: Date;
}

// What the tracker shows of a work (§6): its state, and whether it's
// blocked (§3: an open block a person has to act on). How it shows the
// block is each integration's (Linear and JIRA with a label of their own);
// GitHub Issues doesn't show it: ronin doesn't use its labels (#970).
export interface WorkReflection {
  state: WorkState;
  blocked: boolean;
}

// The states a work is closed in on the tracker: the only ones reflecting
// it can move a closed work to (reflectState never reopens one).
export function isClosingState(state: WorkState): boolean {
  return state === 'done' || state === 'discarded';
}

export interface TaskView {
  position: number;
  title: string;
  state: TaskState;
  // The key of its change in the code integration (owner/repo#N), if it has one.
  change: string | null;
  // The task's own id in the model, which a child work is made once by
  // (#1002), its detail and the positions of the tasks it needs. Without
  // detail, it isn't a child work.
  key?: string;
  body?: string | null;
  dependsOn?: number[];
}

// A work ronin creates in the tracker (#501, B7): a request from the
// portal, an exploration's finding, what a meeting asked for, a spec's.
export interface NewWork {
  title: string;
  body: string;
  // The project its code goes to. A tracker that covers several (GitHub
  // Issues: its repos) creates it in that one; one scope (a Linear team)
  // ignores it.
  project: ProjectRef;
  assignee?: IdentityRef | null;
  // With capabilities.planning: the tracker's project and cycle it goes in.
  projectId?: string;
  cycleId?: string;
  // Where the tracker has types (workTypes): one of their ids. Without it,
  // the default one.
  type?: string;
}

// What a person changes of a work's text.
export interface WorkEdit {
  title?: string;
  body?: string;
}

// A type a work can be created as (#1022): JIRA's issue types (Task, Bug,
// Story), without the ones that group or split others (epics, subtasks).
export interface WorkType {
  id: string;
  name: string;
  // The one a work without a type is created as: the connection's default
  // (configured per connection), else the tracker's own pick.
  default: boolean;
}

// An image ronin puts in a work's description (#501, B7d): a capture of
// the portal's, for the team.
export interface WorkImage {
  name: string;
  contentType: string;
  data: Uint8Array;
}

// A work someone proposed from the tracker, for the core to accept or not.
export interface Proposal {
  ref: ExternalRef;
  proposedBy: IdentityRef | null;
  at: Date;
}

export interface IssuesIntegration extends Connection<IssuesCapabilities> {
  // A ref of a change, where the tracker numbers works and changes alike
  // (GitHub): not_found, it isn't a work.
  get(ref: ExternalRef): Promise<ExternalWork>;
  // Where works are numbered by project (GitHub Issues, GitLab): the ref of
  // the work people call by that number in `project` (#12), without
  // reading it, as the code contract's changeRef. A tracker with keys of
  // its own (ENG-12) doesn't have it. Where works and changes share the
  // numbers, get() of a change's says not_found.
  workRef?(project: ProjectRef, number: number): ExternalRef;
  // Creates it once per key: the key goes where the integration can keep it
  // (a hidden marker in the description) and is looked for before writing,
  // so creating it again returns the one there is.
  create(work: NewWork, key: IdempotencyKey): Promise<ExternalWork>;
  // The types a work can be created as, where the tracker has them (#1022).
  workTypes?(): Promise<WorkType[]>;
  // The statuses a work can be in, where the tracker has its own
  // (capabilities.customStates), for Ajustes to map ronin's states to
  // (#1022, states.ts): reflectState and close move by that mapping.
  statuses?(): Promise<TrackerStatuses>;
  // Replaces its description, keeping the key it was created with. Already
  // like that: nothing.
  updateBody(ref: ExternalRef, body: string): Promise<void>;
  // Works of the connection's scope (a Linear team, a JQL) changed after the cursor.
  changedSince(cursor: Cursor | null): Promise<Page<ExternalWork>>;
  // Moves the tracker's state to the one mapped for `state` (configured per
  // connection), and shows the block or takes it off. Already like that:
  // nothing. No way to the state: no_transition. A closed work stays
  // closed: an open state moves nothing (a person closed it, or ronin did
  // when it ended; reopening one is never a reflection), and done or
  // discarded only changes how it was closed.
  reflectState(ref: ExternalRef, reflection: WorkReflection): Promise<void>;
  // The work's comments, the oldest first: the last `last` (all of them
  // without it). ronin's own come too, with the key's marker as written.
  comments(ref: ExternalRef, opts?: { last?: number }): Promise<WorkComment[]>;
  // Returns the comment's ref. The key goes where the integration can keep
  // it (a hidden marker) and is looked for before writing, unless it's the
  // write's first try.
  comment(ref: ExternalRef, body: string, key: IdempotencyKey, attempt?: WriteAttempt): Promise<ExternalRef>;
  // What a person writes from the dashboard (#970): an issue they create,
  // their comment, closing one. With `as`, their account in the tracker's
  // integration, the write goes with that account's own credential (as the
  // code contract's commentAs and merge do), and the tracker shows them as
  // its author; with null, with the connection's. Without
  // capabilities.personWrites, always with the connection's. No account to
  // write as them with: unauthorized. They don't take an idempotency key:
  // a person writes them once, from a click.
  //
  // In the project's repo where the tracker has works by repo (GitHub
  // Issues), as create; no key marker in its description.
  createAs(work: NewWork, as: IdentityRef | null): Promise<ExternalWork>;
  // Returns the comment's ref.
  commentAs(ref: ExternalRef, body: string, as: IdentityRef | null): Promise<ExternalRef>;
  // Closes it as done or not planned: GitHub's close with its reason, the
  // state ronin's done or discarded is mapped to elsewhere (its block, if
  // it has one, stays). True if it closed it; already closed, nothing and
  // false. No way to that state: no_transition.
  close(ref: ExternalRef, reason: ClosedReason, as: IdentityRef | null): Promise<boolean>;
  // Its title, its description or both, as the person (#1198), keeping the
  // key it was created with. Already like that: nothing. Only where works
  // are numbered by project (workRef): elsewhere the dashboard writes none.
  editAs?(ref: ExternalRef, edit: WorkEdit, as: IdentityRef | null): Promise<void>;
  // null leaves it unassigned. Already like that: nothing.
  assign(ref: ExternalRef, who: IdentityRef | null): Promise<void>;
  // The line a change of `project` carries to tie it to the work (plan B's
  // B4, #501): closing it when the change merges, or only linking it. It's
  // how the tracker reads it: "Closes #12" in GitHub Issues, "Fixes ENG-12"
  // in Linear. One line, no line breaks.
  changeReference(ref: ExternalRef, opts: { closes: boolean; project: ProjectRef }): Promise<string>;
  // Unless capabilities.tasks is 'none' and there are no subWorks: the
  // tracker shows these tasks, all of them (its sub-issues, its checklist),
  // so repeating it writes nothing new. A checklist shows what it can: each
  // task's title, whether it's merged and its change.
  //
  // With capabilities.subWorks and every task with its detail (#1002), each
  // is a child work of `ref`, made once by its key: its title and its detail
  // follow the task, with the children it needs and its change; merged, it
  // closes as done. A child ronin made for a task that's no longer there
  // closes as not planned. One a person closed stays closed.
  // With child works, returns each one by its task. `assignee`: who a child
  // is assigned to when it's made (#1371); later it's whoever people put.
  reflectTasks?(ref: ExternalRef, tasks: TaskView[], opts?: { assignee?: IdentityRef }): Promise<SubWorkRef[] | void>;
  // The people a work of the scope can be assigned to (#1371), where
  // `planning` doesn't give them (JIRA's project).
  assignable?(): Promise<Array<{ id: string; name: string }>>;
  // Iff capabilities.proposals.
  proposals?(cursor: Cursor | null): Promise<Page<Proposal>>;
  // The open works of the scope (a Linear team's) or of `project` (a GitHub
  // repo's), the last changed first, up to `first` (#501, B6d, B7f): what
  // the dashboard offers to delegate, what a meeting is read against.
  openWorks(opts?: { first?: number; project?: ProjectRef }): Promise<ExternalWork[]>;
  // The works of the scope (or of `project`) closed lately, the last
  // changed first, up to `first`, each with the change that closed it:
  // what the dashboard still shows of what ronin worked on. Where the
  // tracker can say it.
  closedWorks?(opts?: { first?: number; project?: ProjectRef }): Promise<ClosedWork[]>;
  // The open works of the scope (or of `project`) assigned to the
  // connection's own account: ronin's, or the token owner's in a local
  // install. The last changed first, up to `first`. It's what the dashboard
  // lists by default (#501): the rest of the tracker is found by searching.
  assigned(opts?: { first?: number; project?: ProjectRef }): Promise<ExternalWork[]>;
  // The works of the scope (or of `project`), open or closed, that the
  // tracker's own search finds for `query` with the connection's
  // permissions: by their key (ENG-12, #12) or their text. The last changed
  // first, up to `first`.
  search(query: string, opts?: { first?: number; project?: ProjectRef }): Promise<ExternalWork[]>;
  // The works right under it, the oldest first (#1124): an epic's issues, a
  // parent issue's sub-issues. What the chat reads of an epic. Where the
  // tracker can say it.
  children?(ref: ExternalRef): Promise<ExternalWork[]>;
  // Shows the work's change in the tracker as a link to it (Linear's
  // attachment), when the tracker doesn't see it on its own as GitHub
  // Issues does. Linking the same change again writes nothing new.
  linkChange?(ref: ExternalRef, change: { url: string; title: string }): Promise<void>;
  // Takes the link to a change out of the tracker's issue (#945): a pull
  // request someone linked by hand and then unlinked. Nothing if it isn't there.
  unlinkChange?(ref: ExternalRef, url: string): Promise<void>;
  // Moves the work forward (#945): a linked pull request merged. With a
  // mapping of its states (#1022), to done's; without one, to the next
  // status its workflow offers from where it is. Returns the status's name,
  // or null when it doesn't move.
  advance?(ref: ExternalRef): Promise<string | null>;
  // Keeps an image in the tracker (Linear's uploads) and returns the URL to
  // show it with in a description, as Markdown. A tracker whose images ronin
  // keeps elsewhere (GitHub Issues: the repo's evidence branch) doesn't
  // have it.
  uploadImage?(image: WorkImage): Promise<string>;
  // Iff capabilities.planning: its projects, cycles and people; a project
  // made once per key; a work moved to a cycle (already there: nothing).
  planning?(): Promise<Planning>;
  // And (#1294) the cycle running now with its works, null without one; and
  // where the works of these keys are planned, without the ones it hasn't.
  currentCycle?(): Promise<TrackerCycle | null>;
  plannedWorks?(keys: string[]): Promise<PlannedWork[]>;
  createProject?(project: NewProject, key: IdempotencyKey): Promise<{ id: string; url: string }>;
  // A spec approved in ronin groups its work (#1141), once per key: Linear
  // makes a project with the spec in its documents and moves the work's
  // issue into it, where its parts go too; JIRA leaves the spec in the
  // epic of its parts. Returns where the spec stays, or null when it
  // doesn't group it (the issue is already in a project of the team's):
  // the issue then links to the spec.
  placeSpec?(ref: ExternalRef, spec: PlacedSpec, key: IdempotencyKey): Promise<{ url: string } | null>;
  // Marks as completed a project ronin made (#1352), once all of its issues
  // are finished. Absent where ronin makes none (GitHub: the parent issue is
  // the work's own).
  completeProject?(ref: ExternalRef): Promise<void>;
  setCycle?(ref: ExternalRef, cycleId: string): Promise<void>;
  // What its works went through, for Métricas (#839, activity.ts): the
  // scope's (a Linear team's), or `project`'s where the tracker has its
  // works by project (a GitHub repo's).
  activity?: WorkActivityRead;
  // What groups its works (#954, projects.ts): an epic, a project, a
  // milestone or a parent issue, with their works.
  projects?: ProjectsRead;
}
