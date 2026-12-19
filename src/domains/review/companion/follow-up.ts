import type { Db } from '@platform/db/db.js';
import type { ChangeCommit, ChangedFile } from '@platform/integrations/contract/code-content.js';
import { log } from '@platform/logger.js';
import { lineTextIn } from '../findings/anchor.js';
import { followUp, listFindings, reanchor, saveFindings } from '../findings/store.js';
import type { FindingOrigin } from '../findings/types.js';
import { numberedDiff } from '../present/diff.js';
import { commitsAfter, parseFollowUp } from '../present/follow-up.js';
import type { Presentation, PresentationRow } from '../present/types.js';
import { followUpText } from './prompts.js';

// Analizar lo nuevo (#1149, part 4): the companion reads only the diff of
// the commits after the last analysis, with the findings already there.
// It closes the ones a commit fixed («Resuelto por <sha>»), says again or
// places again the ones that hold, and leaves the new ones; a resolved one
// doesn't come back (saveFindings keeps it resolved on the same line).

export interface FollowUpDeps {
  db: Db;
  repo: string;
  pr: number;
  // Of the PR's whole diff at the head: where the findings are placed.
  prFiles: ChangedFile[];
  cloneAt: string | null;
  resumed: boolean;
  origin: FindingOrigin;
  commits(): Promise<ChangeCommit[]>;
  compare(from: string, to: string): Promise<ChangedFile[]>;
  say(text: string): Promise<{ ok: boolean; reply: string }>;
}

// The findings it left open, by their ids, and those about what the person asked to look at.
export function leftBy(findings: Array<{ focus?: boolean }>, ids: Array<string | null>): { left: string[]; onFocus: string[] } {
  const left = [...new Set(ids.filter((id): id is string => id !== null))];
  const onFocus = [...new Set(ids.filter((id, i): id is string => id !== null && findings[i]?.focus === true))];

  return { left, onFocus };
}

// Null when its head isn't among the PR's commits any more (a force push):
// then the whole PR is analyzed.
export async function analyzeNew(d: FollowUpDeps, p: PresentationRow & { since: string }): Promise<Presentation | null> {
  const { db, repo, pr } = d;
  const count = commitsAfter(await d.commits(), p.since);
  if (count === null) return null;

  // Each finding on its line at this head, before the agent reads where they are.
  await reanchor(db, { repo, pr, headSha: p.headSha, files: d.prFiles });
  const known = (await listFindings(db, repo, pr)).filter((f) => f.kind !== 'covered');
  const diff = numberedDiff(await d.compare(p.since, p.headSha));

  let result = await d.say(
    followUpText({ headSha: p.headSha, since: p.since, commits: count, cloneAt: d.cloneAt, diff, known, resumed: d.resumed, focus: p.focus }),
  );
  let parsed;
  try {
    if (!result.ok) throw new Error(result.reply.split('\n')[0] || 'el agente no respondió');
    parsed = parseFollowUp(result.reply, d.prFiles, known);
  } catch (error) {
    result = await d.say(`Esa respuesta no sirve: ${(error as Error).message}. Responde solo con el objeto JSON de «Analizar lo nuevo», completo.`);
    if (!result.ok) throw new Error(result.reply.split('\n')[0] || 'el agente no respondió');
    parsed = parseFollowUp(result.reply, d.prFiles, known);
  }
  const { made, said } = parsed;
  if (made.dropped.length) log.info(`compañero ${repo}#${pr}: el análisis de lo nuevo dejó fuera ${made.dropped.join('; ')}`);

  const lineText = lineTextIn(d.prFiles);
  const saved = await saveFindings(db, { repo, pr, headSha: p.headSha, origin: d.origin, findings: made.findings, lineText });
  const done = await followUp(db, { repo, pr, headSha: p.headSha, said, lineText });
  log.info(
    `compañero ${repo}#${pr}: ${count} commits nuevos, ${done.fixed.length} resueltos, ${done.still.length} siguen, ${saved.added} nuevos, ${saved.kept} ya resueltos`,
  );

  return { ...made, ...leftBy(made.findings, saved.ids), commits: count, fixed: done.fixed, still: done.still };
}
