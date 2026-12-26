import { stagedRef } from '@platform/actions/executors.js';
import { replayHeld } from '@platform/actions/stage.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { notifyBlocker } from '@platform/notify/notifier.js';
import { isQuotaWait, logQuotaWait } from '@platform/quotas/gate.js';
import { dropStaged, presentationDue, reviewDue, stagedById, stagedFor, type StagedChange } from '@domains/model/staged.js';
import { modelWrites } from '@domains/model/writes.js';
import type { TrackingIssue } from '@domains/model/types.js';
import { recordStagedReview, reviewStaged } from '@domains/review/internal.js';
import { followUp } from '@domains/review/findings/store.js';
import { presentOwnPr } from '@domains/review/present/own.js';
import { keepStagedFindings, keepStagedPresentation, presentStaged } from '@domains/review/present/staged.js';
import type { Presentation } from '@domains/review/present/types.js';
import { keyOf, setState, targetOf } from '../work.js';
import { aloneOf } from './alone.js';
import { askedOfPart } from './approved-specs.js';

// ronin publishes what a task's run staged (#1220): the branch, pushed
// leased on what it had when the run started, and the pull request opened
// as the run would have. Without a pull request asked for, only the branch,
// as a run that pushed and stopped left it before. What the repository
// refuses blocks the work, with why: a person has to do something.
// A pull request goes out reviewed: ronin's internal review runs first, on
// the staged commit, and its fixes stay staged too (reviewStaged). Then its
// presentation, with its findings, so the PR opens with them (presentStaged).

const nameOf = (issue: TrackingIssue) => (issue.number !== null ? `#${issue.number}` : (issue.work?.key ?? 'el trabajo'));

// Every task of the work with something staged, in order, reviewed first.
// False when one couldn't go: the work is blocked. Without quota for its
// review, it waits, staged, and the rest after it too: the planner goes on
// once there is (decide.ts).
export async function publishWork(issue: TrackingIssue): Promise<boolean> {
  for (const found of await stagedFor(getDb(), activeRepo().productRepo, targetOf(issue))) {
    let staged = found;
    if (reviewDue(staged)) {
      const work = {
        number: issue.number,
        key: keyOf(issue),
        ...(issue.workId ? { workId: issue.workId } : {}),
        ...(await askedOfPart(issue, { position: staged.position })),
        ...(await aloneOf(issue, staged.prNumber ?? undefined)),
      };
      try {
        if (staged.review?.sha !== staged.sha) await reviewStaged(work, staged);
        staged = (await stagedById(getDb(), staged.taskId)) ?? staged;
        if (presentationDue(staged)) await presentStaged(work, staged);
      } catch (error) {
        if (!isQuotaWait(error)) throw error;
        logQuotaWait(`review de ${staged.branch} antes de publicarla`, error);
        return true;
      }
      staged = (await stagedById(getDb(), staged.taskId)) ?? staged;
    }

    if (!(await publishStaged(issue, staged))) return false;
  }

  return true;
}

export async function publishStaged(issue: TrackingIssue, staged: StagedChange): Promise<boolean> {
  const git = async (args: string[]) => (await host().exec('git', args, { cwd: activeRepo().productRepoPath })).stdout.trim();
  const branch = staged.branch;
  // Pushed before, by a pass cut before it opened the pull request: it goes on from there.
  const remote = (await git(['ls-remote', 'origin', `refs/heads/${branch}`])).split(/\s+/)[0] ?? '';
  if (remote !== staged.sha) {
    try {
      await git(['push', `--force-with-lease=refs/heads/${branch}:${staged.lease ?? ''}`, 'origin', `${staged.sha}:refs/heads/${branch}`]);
    } catch (error) {
      const why = refusal(String((error as { stderr?: string }).stderr ?? error));
      log.info(`${nameOf(issue)}: no se pudo publicar la parte ${staged.position} (${why})`);
      await notifyBlocker({
        issueUrl: issue.url,
        reason: 'Falta que alguien haga algo para seguir con este issue',
        cause: 'needs_info',
        waitingFor: 'task',
        excerpt: `No se pudo subir la rama ${branch}: ${why}`,
      });
      await setState(targetOf(issue), 'blocked');
      return false;
    }
  }

  // A commit for its published pull request (#1256): on it, reviewed, and nothing to open.
  if (staged.prNumber !== null) {
    log.info(`${nameOf(issue)}: subidos los commits revisados de la parte ${staged.position} a #${staged.prNumber}`);
    await onPublished(staged.prNumber, staged).catch((error) => log.error(`${nameOf(issue)}: no se pudo dejar la review de #${staged.prNumber}`, error));
    // What its runs answered there, now that the commit is on it.
    if (staged.held?.length)
      await replayHeld(staged.held).catch((error) => log.error(`${nameOf(issue)}: no se pudieron enviar las respuestas de #${staged.prNumber}`, error));
  } else if (staged.title !== null) {
    const opened = await modelWrites().openChange(targetOf(issue), staged.position - 1, {
      branch,
      base: staged.base,
      title: staged.title,
      body: staged.body ?? '',
      draft: false,
      closes: staged.closes,
    });
    log.info(`${nameOf(issue)}: publicada la parte ${staged.position} como #${opened.number}`);
    // Reviewed before going out: its status says so from the start.
    if (staged.review?.sha === staged.sha)
      await recordStagedReview(opened.number, staged.review).catch((error) =>
        log.error(`${nameOf(issue)}: no se pudo anotar la review interna en #${opened.number}`, error),
      );
    await presented(opened.number, staged).catch((error) => log.error(`${nameOf(issue)}: no se pudo dejar la presentación de #${opened.number}`, error));
  } else log.info(`${nameOf(issue)}: subida la rama de la parte ${staged.position}, sin pull request pedido`);

  await git(['update-ref', '-d', stagedRef(branch)]).catch(() => {});
  await dropStaged(getDb(), staged.taskId);

  return true;
}

// Its review on the commit it went out with, what it left for a person,
// the findings the new commits fixed closed, and the presentation of the new head.
async function onPublished(pr: number, staged: StagedChange): Promise<void> {
  const review = staged.review?.sha === staged.sha ? staged.review : null;
  if (review) {
    await recordStagedReview(pr, review);
    await keepStagedFindings(pr, staged);
    if (review.resolved?.length) {
      const done = await followUp(getDb(), {
        repo: activeRepo().productRepo,
        pr,
        headSha: staged.sha,
        said: { fixed: review.resolved, still: [] },
        lineText: () => null,
      });
      log.info(`#${pr}: ${done.fixed.length} hallazgos resueltos por los commits nuevos`);
    }
  }

  await presentOwnPr(pr, staged.sha);
}

// The presentation made before publishing, under its PR; without one (it
// failed, the review didn't run), asked for now, as it was before.
async function presented(pr: number, staged: StagedChange): Promise<void> {
  const made = staged.review?.sha === staged.sha && staged.presentation && 'data' in staged.presentation ? (staged.presentation.data as Presentation) : null;
  if (made) return keepStagedPresentation(pr, staged, made);

  if (staged.review?.sha === staged.sha) await keepStagedFindings(pr, staged);
  await presentOwnPr(pr, staged.sha);
}

// What the repository said, for a person.
export function refusal(stderr: string): string {
  if (/\[rejected\]|stale info/i.test(stderr)) return 'alguien subió otros commits a la rama mientras ronin trabajaba, y no se subió nada';
  const remote = /\[remote rejected\][^\n]*/i.exec(stderr);
  if (!remote) return stderr.trim().split('\n').at(-1) ?? 'el repositorio no la aceptó';
  const reason = /\((.+)\)\s*$/.exec(remote[0])?.[1]?.trim() ?? 'sin motivo';
  if (/workflows?`? (scope|permission)/i.test(reason)) return `el token de ronin no tiene permiso para cambiar .github/workflows/ (${reason})`;

  return `el repositorio la rechazó (${reason})`;
}
