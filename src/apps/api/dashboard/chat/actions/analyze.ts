import type { Db } from '@platform/db/db.js';
import { can } from '@domains/access/team.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { filesContext } from '@apps/api/dashboard/items/service.js';
import { askAnalysis } from '@apps/api/dashboard/items/service/analysis.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { GONE, NO_PERMISSION } from './check.js';

// Analizar este PR from the chat (#1149, part 3): no button of the page
// offers it, so it's checked here, not against the page's list. The
// companion leaves the findings; ronin says how many in the conversation
// that asked, when it ends (../analysis-note.ts).

export const ANALYZE = 'analyze';

// tone: keep, an answer to the agent.
const STARTED = 'Empezó el análisis. Tarda unos minutos: cuando termine, ronin dice aquí cuántos hallazgos dejó. Dilo en una línea, sin adelantar hallazgos.';

// tone: keep, an answer to the agent.
const RUNNING = 'Ya había un análisis en curso de este pull request: ronin dice aquí cuántos hallazgos dejó cuando termine. Dilo en una línea.';

export const isAnalyze = (row: Pick<ChatAction, 'action'>) => row.action === ANALYZE;

export async function runAnalyze(db: Db, row: ChatAction, person: Person): Promise<{ result: Record<string, unknown> } | { why: string }> {
  if (!can(person.access, row.repo, 'acciones')) return { why: NO_PERMISSION };

  const ctx = await filesContext(person.access, row.item);
  if (!ctx || ctx.entry.productRepo !== row.repo) return { why: GONE };
  if (!ctx.files.headSha) return { why: `No se pudo leer el pull request: ${ctx.files.error ?? 'sin su último commit'}.` };

  const focus = typeof row.input.focus === 'string' && row.input.focus.trim() ? row.input.focus.trim() : null;
  const onlyNew = row.input.new === true;
  const { existing } = await askAnalysis(db, ctx, { by: row.askedBy, again: true, focus, askedIn: row.conversationId, onlyNew });

  return { result: { message: existing ? RUNNING : STARTED } };
}
