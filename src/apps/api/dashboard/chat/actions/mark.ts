import type { Db } from '@platform/db/db.js';
import { can } from '@domains/access/team.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { lineTextIn } from '@domains/review/findings/anchor.js';
import { markAnswer } from '@domains/review/findings/answers.js';
import type { NewFinding } from '@domains/review/findings/store.js';
import { parseLight } from '@domains/review/present/light.js';
import { filesContext } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { GONE, NO_PERMISSION } from './check.js';

// The answer to a question marks the code that holds it up (#1149, part 5):
// at once, on the lines of the head's diff, kept with the person's message
// it answers. The page shows them under the answer and in Archivos.

export const MARK = 'mark';

export const isMark = (row: Pick<ChatAction, 'action'>) => row.action === MARK;

// tone: keep, an answer to the agent.
const NONE_LEFT = 'Ninguna marca quedó: sus líneas no están en el diff del pull request. Responde sin ellas.';

export async function runMark(db: Db, row: ChatAction, person: Person): Promise<{ result: Record<string, unknown> } | { why: string }> {
  if (!can(person.access, row.repo, 'acciones')) return { why: NO_PERMISSION };
  if (row.messageN === null) return { why: 'Las marcas van con la respuesta a un mensaje.' };

  const ctx = await filesContext(person.access, row.item);
  if (!ctx || ctx.entry.productRepo !== row.repo) return { why: GONE };
  if (!ctx.files.headSha) return { why: `No se pudo leer el pull request: ${ctx.files.error ?? 'sin su último commit'}.` };

  // Checked as an analysis's findings, «covered» allowed; one without lines can't be underlined.
  const read = parseLight(JSON.stringify({ findings: row.input.marks ?? [] }), ctx.files.files, { covered: true });
  const marks: NewFinding[] = read.findings.filter((f) => f.from !== undefined);
  const saved = await markAnswer(db, {
    repo: row.repo,
    pr: ctx.prNumber,
    conversationId: row.conversationId,
    answerTo: row.messageN,
    headSha: ctx.files.headSha,
    marks,
    lineText: lineTextIn(ctx.files.files),
  });
  const left = saved.ids.filter((id): id is string => id !== null);
  // tone: keep, an answer to the agent.
  const message = left.length
    ? `${left.length === 1 ? 'Quedó 1 marca' : `Quedaron ${left.length} marcas`} en el diff, enlazadas bajo tu respuesta: no repitas la lista de líneas.${saved.kept ? ` ${saved.kept} ya estaban resueltas y no vuelven.` : ''}`
    : NONE_LEFT;

  return { result: { message, marked: left.length, ...(read.dropped.length ? { dropped: read.dropped } : {}) } };
}
