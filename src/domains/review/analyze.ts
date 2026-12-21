import { activeRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { fetchCommit, isCommitAvailable, pinReviewedSha } from '@platform/git/worktree.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { isQuotaWait } from '@platform/quotas/gate.js';
import { setLastReviewedSha } from '@platform/state/local-state.js';
import { isRonin, reviewCode } from './code.js';
import { leftBy } from './companion/follow-up.js';
import { lineTextIn } from './findings/anchor.js';
import { shownOf } from './findings/from-review.js';
import { saveFindings } from './findings/store.js';
import { branchFilesAt } from './present/local-files.js';
import { claimAnalysis, finishPresentation, releaseAnalysis, requestPresentation, roninLogin } from './present/store.js';
import type { PresentationRow } from './present/types.js';
import { reviewPr, type ReviewRun } from './publish.js';
import type { ReviewCandidate } from './types.js';

// The review as the analysis of a PR (#1244): what it finds goes to
// pr_findings, underlined in Archivos and told in the chat, and nothing is
// published on GitHub. The automatic review of someone else's PR and
// «Analizar» from the chat are this same review; the second one, asked by a
// person, is made by the tick (analysisJobs), not by the PR's companion.

type Key = { repo: string; pr: number; headSha: string };

// What it found, kept on the PR's head, and the analysis made with it. What
// was there before the PR isn't its to show. Returns how many it showed.
export async function keepReview(candidate: ReviewCandidate, run: ReviewRun, key: Key, commits?: number): Promise<number> {
  const db = getDb();
  const shown = run.findings.filter((f) => f.origin?.kind !== 'preexisting').map(shownOf);
  const paths = [...new Set(shown.map((f) => f.path))];
  // Only the files of what it found: the diff of a whole PR can be huge.
  const files = paths.length ? await branchFilesAt(candidate.baseRefName, candidate.headSha, paths) : [];
  const saved = shown.length
    ? await saveFindings(db, { ...key, origin: 'reading', findings: shown, lineText: lineTextIn(files) })
    : { added: 0, updated: 0, kept: 0, skipped: 0, ids: [] };
  log.info(
    `review de ${key.repo}#${key.pr} (${key.headSha.slice(0, 7)}): ${saved.added} hallazgos nuevos, ${saved.updated} al día, ${saved.skipped} sin líneas`,
  );

  await finishPresentation(db, key, {
    data: {
      summary: [],
      files: [],
      findings: shown,
      questions: [],
      dropped: [],
      ...leftBy(shown, saved.ids),
      ...(commits !== undefined ? { commits, fixed: [], still: [] } : {}),
    },
    source: 'review',
  });

  return shown.length;
}

// The head of the analysis before, if its commit can be had: the review then reads only what came after.
async function availableSince(sha: string | null): Promise<string | undefined> {
  if (!sha) return undefined;
  if (await isCommitAvailable(sha)) return sha;
  await fetchCommit(sha).catch(() => {});

  return (await isCommitAvailable(sha)) ? sha : undefined;
}

async function commitsBetween(from: string, to: string): Promise<number> {
  const out = await host().exec('git', ['rev-list', '--count', `${from}..${to}`], { cwd: activeRepo().productRepoPath });

  return Number(out.stdout.trim()) || 0;
}

// One asked for in the chat or Archivos, taken and made. Without quota it
// isn't taken: it waits for the next tick.
export async function analyzeAsked(row: PresentationRow): Promise<void> {
  const db = getDb();
  const key = { repo: row.repo, pr: row.pr, headSha: row.headSha };
  if (!(await claimAnalysis(db, key))) return;

  try {
    const repo = await reviewCode();
    const pr = await repo.code.getChange(repo.change(row.pr));
    const byRonin = isRonin(repo.code, pr.author);
    const since = await availableSince(row.since);
    const candidate: ReviewCandidate = {
      prNumber: row.pr,
      headRefName: pr.branch,
      headSha: row.headSha,
      baseRefName: pr.base,
      ...(since ? { previousSha: since } : {}),
      threadHistory: [],
      openThreads: [],
      mentions: [],
      canExecute: !pr.fromFork,
      ...(row.focus ? { focus: row.focus } : {}),
      ...(byRonin ? { byRonin: true } : {}),
    };
    const run = await reviewPr(candidate);
    await keepReview(candidate, run, key, since ? await commitsBetween(since, row.headSha) : undefined);
    // Someone else's: the automatic review doesn't read this head again.
    if (!byRonin) await setLastReviewedSha(row.pr, row.headSha);
  } catch (error) {
    if (isQuotaWait(error)) {
      // Back to waiting, as it was asked: the next tick with quota makes it.
      await releaseAnalysis(db, key);
      throw error;
    }

    log.error(`review de ${row.repo}#${row.pr} pedida desde el tablero`, error);
    await finishPresentation(db, key, { error: (error as Error).message.split('\n')[0]!.slice(0, 300) });
  }
}

// The automatic review of someone else's PR, on a head it hasn't read: an
// analysis like the one asked for, made right away, under ronin's name.
export async function reviewExternal(candidate: ReviewCandidate): Promise<number> {
  const db = getDb();
  const key = { repo: activeRepo().productRepo, pr: candidate.prNumber, headSha: candidate.headSha };
  await requestPresentation(db, { ...key, by: roninLogin(), source: 'review', again: true, running: true });
  try {
    const run = await reviewPr(candidate);
    const shown = await keepReview(candidate, run, key);
    // Kept for the next incremental review; a failure here only costs that.
    await pinReviewedSha(candidate.prNumber, candidate.headSha).catch((error) =>
      log.error(`review de ${key.repo}#${key.pr}: no se pudo fijar el SHA revisado`, error),
    );

    return shown;
  } catch (error) {
    await finishPresentation(db, key, { error: (error as Error).message.split('\n')[0]!.slice(0, 300) });
    throw error;
  }
}
