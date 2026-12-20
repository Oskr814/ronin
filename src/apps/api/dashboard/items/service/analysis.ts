import { sameIdentity } from '@platform/integrations/contract/common.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { ensureCompanion } from '@domains/review/companion/launch.js';
import { stampCompanion } from '@domains/review/companion/store.js';
import { lastAnalyzed, requestPresentation, tellChatToo } from '@domains/review/present/store.js';
import type { PresentationRow } from '@domains/review/present/types.js';
import type { filesContext } from './context.js';

// Asking ronin to analyze a PR (#479, #1149): its companion reads the head
// and leaves findings on the code. From the chat (part 3) with what to look
// at above all and the conversation where it says how it went; the route of
// Archivos, without them.

type FilesCtx = NonNullable<Awaited<ReturnType<typeof filesContext>>>;

export interface AnalysisAsk {
  by: string;
  // Made over, even if this head has one.
  again: boolean;
  focus?: string | null;
  askedIn?: string | null;
  // Only the commits after the last analysis (part 4): the whole PR if there was none.
  onlyNew?: boolean;
}

// The head's: `existing`, one already being made (or made, without `again`).
export async function askAnalysis(db: Db, ctx: FilesCtx, ask: AnalysisAsk): Promise<{ row: PresentationRow; existing: boolean }> {
  const repo = ctx.entry.productRepo;
  const headSha = ctx.files.headSha;
  // ronin's PR, the one the connection's account opened, is told from the session that wrote it.
  const code = await codeOf(repo);
  const last = ask.onlyNew ? await lastAnalyzed(db, repo, ctx.prNumber) : null;
  const asked = await requestPresentation(db, {
    repo,
    pr: ctx.prNumber,
    headSha,
    by: ask.by,
    source: sameIdentity(ctx.files.authorRef ?? null, code.code.actor.identity) ? 'run' : 'reading',
    again: ask.again,
    focus: ask.focus ?? null,
    askedIn: ask.askedIn ?? null,
    since: last && last !== headSha ? last : null,
  });
  if (asked.existing) {
    if (ask.askedIn && !asked.row.askedIn) await tellChatToo(db, { repo, pr: ctx.prNumber, headSha }, ask.askedIn);

    return asked;
  }

  await stampCompanion(db, repo, ctx.prNumber, 'watched_at');
  await ensureCompanion(db, { repo, pr: ctx.prNumber });
  log.info(`tablero: ${ask.by} pidió analizar ${repo}#${ctx.prNumber} (${headSha.slice(0, 7)})${ask.askedIn ? ' desde el chat' : ''}`);

  return asked;
}
