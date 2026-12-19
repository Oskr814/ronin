import { getDb } from '@platform/db/db.js';
import { addMessage, getConversation } from '@domains/chat/store.js';
import type { ChatMessage } from '@domains/chat/types.js';
import { listFindings } from '@domains/review/findings/store.js';
import type { StoredFinding } from '@domains/review/findings/types.js';
import { lastAskedInChat } from '@domains/review/present/store.js';
import type { PresentationRow } from '@domains/review/present/types.js';
import type { ChatFindingsLeft, FindingPlace } from './types.js';

// An analysis asked for in the chat (#1149, part 3) ends with one line of
// ronin's in the conversation that asked: how many findings it left, the
// possible errors first, and how many are about what the person asked to
// look at. Its text is for the history and the agent; its event, for the
// page, which draws a chip to each finding. Only one asked in the chat says
// it: ronin's own PR gets its findings without anyone asking.

export const FINDINGS_LEFT = 'findings-left';

const placeOf = (f: StoredFinding): FindingPlace => ({ id: f.id, path: f.path, line: f.lineFrom });

const base = (path: string) => path.split('/').at(-1) ?? path;

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

// What it says, as text: the page draws it with chips (FindingsLeft).
export function findingsLeftText(d: ChatFindingsLeft): string {
  if (d.error) return `No se pudo analizar el pull request: ${d.error}`;
  if (!d.count) return d.focus ? `No hay nada que merezca un hallazgo, tampoco sobre ${d.focus}.` : 'No hay nada que merezca un hallazgo.';

  const where = (p: FindingPlace) => `${base(p.path)}:${p.line}`;
  const bugs = d.bugs.length
    ? ` Primero, ${d.bugs.length === 1 ? 'un posible error' : `${d.bugs.length} posibles errores`}: ${d.bugs.map(where).join(', ')}.`
    : '';

  return `${d.count === 1 ? 'Queda' : 'Quedan'} ${many(d.count, 'hallazgo', 'hallazgos')} en el diff.${bugs}${focusLine(d)}`;
}

export function focusLine(d: Pick<ChatFindingsLeft, 'focus' | 'onFocus'>): string {
  if (!d.focus) return '';
  if (!d.onFocus) return ` Ninguno tiene que ver con ${d.focus}.`;

  return ` ${d.onFocus} ${d.onFocus === 1 ? 'tiene' : 'tienen'} que ver con ${d.focus}.`;
}

// From the finished analysis and the PR's findings now.
export function findingsLeftOf(row: PresentationRow, findings: StoredFinding[]): ChatFindingsLeft {
  const focus = row.focus ? { focus: row.focus } : {};
  if (row.status === 'failed') return { count: 0, bugs: [], error: row.error ?? 'ronin no respondió', ...focus };

  const byId = new Map(findings.map((f) => [f.id, f]));
  const left = (row.data?.left ?? []).flatMap((id) => byId.get(id) ?? []);
  const onFocus = new Set(row.data?.onFocus ?? []);

  return {
    count: left.length,
    ...(left[0] ? { first: placeOf(left[0]) } : {}),
    bugs: left.filter((f) => f.kind === 'bug').map(placeOf),
    ...focus,
    ...(row.focus ? { onFocus: left.filter((f) => onFocus.has(f.id)).length } : {}),
  };
}

export const findingsLeftOfMessage = (m: Pick<ChatMessage, 'event'>): ChatFindingsLeft | null =>
  m.event?.code === FINDINGS_LEFT && m.event.data ? (m.event.data as ChatFindingsLeft) : null;

// Once per analysis, when it ends: the bus may say it twice, and says it while it's made too.
export async function noteAnalysis(repo: string, pr: number): Promise<void> {
  const db = getDb();
  const row = await lastAskedInChat(db, repo, pr);
  if (!row?.askedIn || (row.status !== 'ready' && row.status !== 'failed')) return;

  const conversation = await getConversation(db, row.askedIn);
  if (!conversation) return;

  const data = findingsLeftOf(row, row.status === 'ready' ? await listFindings(db, repo, pr) : []);
  await addMessage(db, conversation, {
    kind: 'ronin',
    text: findingsLeftText(data),
    status: 'done',
    clientId: `${FINDINGS_LEFT}:${repo}#${pr}@${row.headSha}:${row.requestedAt}`,
    event: { code: FINDINGS_LEFT, data },
  });
}
