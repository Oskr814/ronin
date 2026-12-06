import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { documentStore } from '@platform/store/document-store.js';
import { notesHash } from './extract.js';
import type { Extracted, Meeting, MeetingEvent, MeetingMessage, NewMeeting } from './types.js';
import { DomainError } from '@platform/errors.js';

// The meetings whose notes the team uploads to the dashboard (#62). One
// folder per meeting under <MEETINGS_DATA_DIR>/meetings/<n>/: meeting.json,
// the notes as text (notes.txt) and the file as it was uploaded. Numbered
// across every repo (R-1, R-2…). One meeting is of one repo: what it says
// of another stays out.
//
// The meetings are the table meetings (#235, stage 2); the notes and the
// file stay in the folder.

const meetingsDir = () => join(config.meetings.dataDir, 'meetings');
export const meetingDir = (n: number) => join(meetingsDir(), String(n));
export const notesPath = (n: number) => join(meetingDir(n), 'notes.txt');

export class DuplicateMeeting extends DomainError {
  constructor(readonly number: number) {
    super(`Esas notas ya se subieron: R-${number}.`, { status: 409, details: { number } });
  }
}

class MissingMeeting extends Error {}

// The table meetings (#235, stage 2). A new number and its check for
// repeated notes take turns under one lock.
const store = documentStore<Meeting>({
  table: 'meetings',
  lock: 'meetings',
  columns: (m) => ({ repo: m.repo, hash: m.hash, status: m.status }),
  missing: () => {
    throw new MissingMeeting('No existe esa reunión.');
  },
});

export const getMeeting = store.get;
export const listMeetings = store.list;

export const readNotes = (n: number) => readFile(notesPath(n), 'utf8');

// The notes' lines with text, numbered from 1: what ronin cites them by.
export const noteLines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

export const updateMeeting = store.update;

// Distributive, so each event kind keeps its own fields.
type NewEvent = MeetingEvent extends infer E ? (E extends MeetingEvent ? Omit<E, 'at'> : never) : never;

export function addEvent(meeting: Meeting, event: NewEvent, now = new Date()): void {
  meeting.events.push({ ...event, at: now.toISOString() } as MeetingEvent);
}

export const noteEvent = (n: number, event: NewEvent) => updateMeeting(n, (m) => addEvent(m, event));

export const MESSAGE_MAX = 4000;

// A message added to the meeting's conversation (#841).
export function addMessage(meeting: Meeting, message: Omit<MeetingMessage, 'id' | 'at'>, now = new Date()): void {
  const messages = (meeting.messages ??= []);
  messages.push({ ...message, id: (messages.at(-1)?.id ?? 0) + 1, at: now.toISOString() });
}

// What ronin proposed can be adjusted while it waits for review, before
// anything of it was created: an adjustment proposes it all again.
export const adjustable = (m: Meeting) => (m.status === 'review' || m.status === 'empty') && !Object.values(m.results ?? {}).some((r) => r.ok);

// Someone asks ronin to adjust what it proposed (#841): it reads the meeting
// again, resuming its session, with the message. False when it can't be adjusted.
export async function askAdjustment(n: number, by: string, text: string): Promise<boolean> {
  let asked = false;
  await updateMeeting(n, (m) => {
    if (!adjustable(m)) return m;

    addMessage(m, { from: 'person', by, text });
    m.status = 'pending';
    addEvent(m, { kind: 'adjust', by });
    asked = true;

    return m;
  });

  return asked;
}

// An error's first line, short enough for the activity.
export const errorLine = (error: unknown) =>
  String((error as Error)?.message ?? error)
    .split('\n')[0]
    .slice(0, 300);

export const ORIGINAL_EXT: Record<Extracted['kind'], string> = { pdf: 'pdf', docx: 'docx', text: 'txt' };

export const TITLE_MAX = 120;

// The person's, the file's name without its extension, or the notes' first line.
export function meetingTitle(title: string | undefined, fileName: string | undefined, text: string): string {
  const pick =
    [title, fileName?.replace(/\.[^.]+$/, ''), text.split('\n').find((line) => line.trim())].map((s) => (s ?? '').replace(/\s+/g, ' ').trim()).find(Boolean) ??
    'Reunión';
  return pick.length > TITLE_MAX ? `${pick.slice(0, TITLE_MAX - 1)}…` : pick;
}

// Numbered and checked for a repeat under the same lock: the same notes
// uploaded twice at once get one number. The notes are written to their
// folder before the meeting is saved: if the disk fails, no meeting is left
// without its notes.
export function createMeeting(input: NewMeeting, now = new Date()): Promise<Meeting> {
  const hash = notesHash(input.notes.text);
  return store.create(
    (number) => writeMeetingFiles(number, hash, input, now),
    async (trx) => {
      const seen = await trx.selectFrom('meetings').select('number').where('repo', '=', input.repo).where('hash', '=', hash).executeTakeFirst();
      if (seen) throw new DuplicateMeeting(seen.number);
    },
  );
}

// Its folder, with the notes and the file, and the record that goes with them.
async function writeMeetingFiles(number: number, hash: string, input: NewMeeting, now: Date): Promise<Meeting> {
  const at = now.toISOString();
  await mkdir(meetingDir(number), { recursive: true, mode: 0o700 });
  await writeFile(notesPath(number), input.notes.text, { mode: 0o600 });
  let file: string | undefined;
  if (input.file) {
    file = `original.${ORIGINAL_EXT[input.notes.kind]}`;
    await writeFile(join(meetingDir(number), file), input.file.data, { mode: 0o600 });
  }
  const meeting: Meeting = {
    number,
    repo: input.repo,
    title: meetingTitle(input.title, input.file?.name, input.notes.text),
    ...(input.at ? { at: input.at } : {}),
    ...(input.link ? { link: input.link } : {}),
    by: input.by,
    source: input.file
      ? { kind: input.notes.kind, name: input.file.name, bytes: input.file.data.length, ...(input.notes.pages ? { pages: input.notes.pages } : {}), file }
      : { kind: 'pasted' },
    chars: input.notes.text.length,
    hash,
    status: 'pending',
    events: [{ kind: 'uploaded', by: input.by, at }],
    createdAt: at,
    updatedAt: at,
  };
  return meeting;
}

// The uploaded file, by the name meeting.json gives it: never a path the URL makes up.
export async function readOriginal(m: Meeting): Promise<Buffer | null> {
  if (!m.source.file) return null;
  return readFile(join(meetingDir(m.number), m.source.file)).catch(() => null);
}
