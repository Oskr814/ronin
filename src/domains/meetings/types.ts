// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export type SourceKind = 'pdf' | 'docx' | 'text';

export interface Extracted {
  kind: SourceKind;
  text: string;
  // A PDF's.
  pages?: number;
}

export type MeetingStatus =
  // Uploaded: its worker reads it as soon as there's a slot.
  | 'pending'
  // ronin is reading it (read.ts).
  | 'reading'
  // ronin proposed work out of it: someone reviews it.
  | 'review'
  // Nothing to do came out of it: ronin proposed nothing.
  | 'empty'
  // The reading failed: someone can ask for it again.
  | 'failed'
  // Someone approved what they chose of it, and all of that was created.
  | 'done'
  // Someone set all of it aside: nothing was created.
  | 'discarded';

// Where a proposed issue goes in Linear: the team's current cycle or the next one.
export type ProposedCycle = 'current' | 'next';

// What ronin proposes out of a meeting (proposals.ts checks what its agent
// wrote). `cites`: the lines of the notes that justify it, numbered from 1
// (noteLines).
export interface ProposedIssue {
  id: string;
  title: string;
  body: string;
  why: string;
  cites: number[];
  // An existing Linear project, by name; an issue of a new project goes inside it instead.
  project?: string;
  cycle?: ProposedCycle;
  // Who takes it (#1146), one of the Linear team's by name, if the notes say so.
  assignee?: string;
}

export interface ProposedProject {
  id: string;
  name: string;
  description: string;
  why: string;
  cites: number[];
  // A person of the Linear team, by name.
  lead?: string;
  issues: ProposedIssue[];
}

// On an issue that's already open: what the meeting adds to it.
export interface ProposedComment {
  id: string;
  // A GitHub issue's number, or the key of an issue of another tracker (ENG-12, #501 B7f).
  issue: number | string;
  issueTitle: string;
  body: string;
  why: string;
  cites: number[];
  cycle?: ProposedCycle;
}

// What was talked about and asks for no new work, and why.
export interface Discarded {
  topic: string;
  why: string;
  cites: number[];
}

export interface Proposals {
  // What the meeting was about, in ronin's words.
  summary: string;
  projects: ProposedProject[];
  issues: ProposedIssue[];
  comments: ProposedComment[];
  discarded: Discarded[];
  at: string;
}

export type MeetingEvent = { at: string } & (
  | { kind: 'uploaded'; by: string }
  // Who launched its worker: the server on upload or retry, the tick when the one before died.
  | { kind: 'worker'; by: 'server' | 'tick'; pid: number }
  | { kind: 'retried'; by: string }
  | { kind: 'read'; projects: number; issues: number; comments: number; discarded: number }
  | { kind: 'failed'; error: string }
  | { kind: 'mail'; ok: boolean }
  // What someone approved: how much was created and how much failed.
  | { kind: 'approved'; by: string; created: number; failed: number }
  | { kind: 'discarded'; by: string }
  // Someone asked ronin to adjust what it proposed (#841).
  | { kind: 'adjust'; by: string }
);

// The conversation over what ronin proposed (#841): the team asks for an
// adjustment, and ronin answers with what it changed.
export interface MeetingMessage {
  id: number;
  from: 'person' | 'ronin';
  // The GitHub login of who wrote it, a person's.
  by?: string;
  text: string;
  at: string;
}

// What became of a proposal someone approved (meetings/approve.ts),
// by its id: what was created, or why it couldn't be. One created is never
// created again.
// `number`: a GitHub issue's; `key`: an issue's of another tracker (#501, B7f).
export type ProposalOutcome = { ok: true; url: string; number?: number; key?: string; projectId?: string } | { ok: false; error: string };

export type ProposalResult = { by: string; at: string } & ProposalOutcome;

export interface MeetingSource {
  kind: Extracted['kind'] | 'pasted';
  // The uploaded file's name, as it came.
  name?: string;
  bytes?: number;
  pages?: number;
  // The file kept under the meeting's folder.
  file?: string;
}

export interface Meeting {
  number: number;
  repo: string;
  title: string;
  // When it was, if the person said.
  at?: string;
  // The meeting's or its recording's.
  link?: string;
  // The GitHub login of who uploaded it.
  by: string;
  source: MeetingSource;
  chars: number;
  // Of the notes' text (notesHash): the same notes aren't uploaded twice to a repo.
  hash: string;
  status: MeetingStatus;
  // The worker reading it, so the tick can tell when it died.
  worker?: { pid: number; mark?: string | null; since: string };
  proposals?: Proposals;
  results?: Record<string, ProposalResult>;
  messages?: MeetingMessage[];
  // The agent's session that read it (#841), for the next reading to resume,
  // and how many of the messages it already had.
  agent?: { session: string; seen: number };
  events: MeetingEvent[];
  createdAt: string;
  updatedAt: string;
}

export interface NewMeeting {
  repo: string;
  by: string;
  title?: string;
  at?: string;
  link?: string;
  notes: Extracted;
  // The file, when it came as one.
  file?: { name: string; data: Buffer };
}
