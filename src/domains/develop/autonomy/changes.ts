import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { commentOnPr, prFileStatuses } from '@domains/model/repo-code.js';
import { log } from '@platform/logger.js';
import { getInternalReviews, recordOwnApproval } from '@platform/state/local-state.js';
import { SCOPES, type Scope } from '@platform/agents/scope.js';
import { readZones } from '@platform/agents/zones.js';
import type { PullRequestStatus, WorkTechnical } from '@domains/model/types.js';
import { hasUnfixed } from '@domains/review/findings/store.js';
import { gateOf } from './gate.js';
import { autonomyDb, goesAlone, LEVEL_NAME, LEVELS, levelOf, lowerLevel, tacitWindowOf } from './levels.js';
import type { ReviewLevel, Shadowed } from './types.js';

// Each change of any work by the autonomy of its app and scope (#839), as
// a portal request's (portal/autonomy.ts): the scope is the estimate of the
// work's technical proposal, and its app the one most of the proposal's
// files fall in. Without an app there's no level, and a dev reviews it.
//
//   review: nothing changes.
//   shadow: the gates on each head say whether ronin would have let it go,
//           and the person's review (or their merge) whether they agreed.
//   tacit:  the gates on each head, once its internal review ended; passed,
//           a window of the scope's hours from the first time, and then
//           ronin approves it in ronin.
//   free:   the same gates; passed, ronin approves it.
//
// A bug or a risk ronin couldn't fix is one more gate (#1450): the change
// waits for a person. What it decided isn't: it's told on the PR's code.
//
// The approval is the one the auto-merge counts, on that head: a new push
// gates again. Someone asking for changes on a tacit or free one stops it
// and lowers the level one step. The level a change starts with stays its
// own, even if the scope's changes later. A work whose level someone fixed
// (a portal request a dev decided, #838) goes by that one.

export interface ChangeAutonomy {
  repo: string;
  pr: number;
  issueNumber: number | null;
  app: string;
  scope: Scope;
  level: ReviewLevel;
  wouldRelease: boolean | null;
  agreed: boolean | null;
  gatedSha: string | null;
  reasons: string[];
  until: string | null;
  approvedSha: string | null;
  stoppedAt: string | null;
}

export type ChangeStep = 'none' | 'shadow' | 'agreed' | 'reviewing' | 'fallback' | 'window' | 'approved' | 'stopped';

type SeenPr = Pick<PullRequestStatus, 'number' | 'state' | 'reviewDecision' | 'headRefOid'>;

export async function changeAutonomyOf(db: Db, repo: string, pr: number): Promise<ChangeAutonomy | null> {
  const r = await db.selectFrom('change_autonomy').selectAll().where('repo', '=', repo).where('pr', '=', pr).executeTakeFirst();
  if (!r || !SCOPES.includes(r.scope as Scope) || !LEVELS.includes(r.level as ReviewLevel)) return null;

  return {
    repo: r.repo,
    pr: r.pr,
    issueNumber: r.issue_number,
    app: r.app,
    scope: r.scope as Scope,
    level: r.level as ReviewLevel,
    wouldRelease: r.would_release,
    agreed: r.agreed,
    gatedSha: r.gated_sha,
    reasons: Array.isArray(r.reasons) ? (r.reasons as string[]) : [],
    until: r.until ? new Date(r.until).toISOString() : null,
    approvedSha: r.approved_sha,
    stoppedAt: r.stopped_at ? new Date(r.stopped_at).toISOString() : null,
  };
}

async function save(db: Db, c: ChangeAutonomy): Promise<void> {
  const row = {
    repo: c.repo,
    pr: c.pr,
    issue_number: c.issueNumber,
    app: c.app,
    scope: c.scope,
    level: c.level,
    would_release: c.wouldRelease,
    agreed: c.agreed,
    gated_sha: c.gatedSha,
    reasons: JSON.stringify(c.reasons),
    until: c.until,
    approved_sha: c.approvedSha,
    stopped_at: c.stoppedAt,
  };
  await db
    .insertInto('change_autonomy')
    .values(row)
    .onConflict((oc) => oc.columns(['repo', 'pr']).doUpdateSet(row))
    .execute();
}

// The gates on the PR's head, at the level they're read with.
async function gate(technical: WorkTechnical, level: ReviewLevel, pr: number) {
  const entry = activeRepo();

  return gateOf({
    estimated: technical.estimate.scope,
    proposal: technical.proposal,
    level,
    files: await prFileStatuses(pr),
    zones: await readZones(entry.productRepoPath, entry.worktreeBaseRef ?? config.worktreeBaseRef),
  });
}

// The internal review of the PR's head: whether it ended, or didn't run (#491).
async function reviewEnded(pr: SeenPr): Promise<boolean> {
  const { reviewed, failed } = await getInternalReviews();

  return reviewed[pr.number] === pr.headRefOid || failed[pr.number] === pr.headRefOid;
}

// What it couldn't fix, on this head or still there from one before.
const UNFIXED = 'queda un error o un riesgo importante sin corregir';
async function unfixedOn(db: Db, repo: string, pr: SeenPr): Promise<string[]> {
  const { unfixed } = await getInternalReviews();

  return unfixed[pr.number] === pr.headRefOid || (await hasUnfixed(db, repo, pr.number)) ? [UNFIXED] : [];
}

// Whether a change goes on without a person's review, if it passes its
// gates: its internal review then leaves no decision open (#1450). `pr`:
// its pull request, if it has one, whose level is the one it started with.
export async function goesOnAlone(technical: WorkTechnical | null, pr?: number): Promise<boolean> {
  if (!technical?.app) return false;

  const db = autonomyDb();
  const repo = activeRepo().productRepo;
  const known = pr === undefined ? null : await changeAutonomyOf(db, repo, pr);
  if (known?.stoppedAt) return false;

  return goesAlone(known?.level ?? technical.level ?? (await levelOf(db, { repo, app: technical.app, scope: technical.estimate.scope })));
}

// What a person reads on the PR when ronin stops going on by itself, or
// starts waiting. Best effort: without it, the change goes on the same.
async function say(pr: number, body: string): Promise<void> {
  await commentOnPr(pr, body, 'autonomy', { again: true }).catch((error) => log.error(`autonomía: no se pudo comentar en el pull request #${pr}`, error));
}

const hours = (ms: number) => {
  const n = Math.round(ms / (60 * 60 * 1000));

  return n === 1 ? '1 hora' : `${n} horas`;
};

// Each pass over an open PR of a work that left its technical proposal.
// Returns what it did, for the log and the tests.
export async function changeAutonomyStep(input: { technical: WorkTechnical; issueNumber: number | null; pr: SeenPr; now?: Date }): Promise<ChangeStep> {
  const { technical, pr } = input;
  const now = input.now ?? new Date();
  const db = autonomyDb();
  const repo = activeRepo().productRepo;
  if (!technical.app || pr.state !== 'OPEN') return 'none';

  const scope = technical.estimate.scope;
  const at = { repo, app: technical.app, scope };
  const known = await changeAutonomyOf(db, repo, pr.number);
  if (known?.stoppedAt) return 'none';

  const level = known?.level ?? technical.level ?? (await levelOf(db, at));
  if (level === 'review') return 'none';

  const change: ChangeAutonomy = known ?? {
    ...at,
    pr: pr.number,
    issueNumber: input.issueNumber,
    level,
    wouldRelease: null,
    agreed: null,
    gatedSha: null,
    reasons: [],
    until: null,
    approvedSha: null,
    stoppedAt: null,
  };

  return level === 'shadow' ? shadowStep(db, change, technical, pr) : aloneStep(db, change, technical, pr, now);
}

async function shadowStep(db: Db, change: ChangeAutonomy, technical: WorkTechnical, pr: SeenPr): Promise<ChangeStep> {
  if (change.agreed !== null) return 'none';

  // The person decided: agreed when it's what ronin would have done.
  const decided = pr.reviewDecision === 'APPROVED' || pr.reviewDecision === 'CHANGES_REQUESTED';
  if (decided && change.wouldRelease !== null) {
    await save(db, { ...change, agreed: change.wouldRelease === (pr.reviewDecision === 'APPROVED') });

    return 'agreed';
  }

  if (change.gatedSha === pr.headRefOid) return 'none';

  // What it would have done: going on alone at the most its scope reaches.
  const gated = await gate(technical, 'tacit', pr.number);
  const reasons = [...gated.reasons, ...(await unfixedOn(db, change.repo, pr))];
  await save(db, { ...change, gatedSha: pr.headRefOid, wouldRelease: reasons.length === 0, reasons });
  log.info(
    `autonomía: pull request #${pr.number} en sombra: ronin ${reasons.length ? `lo habría dejado a un dev (${reasons.join('; ')})` : 'lo habría dejado seguir'}`,
  );

  return 'shadow';
}

async function aloneStep(db: Db, change: ChangeAutonomy, technical: WorkTechnical, pr: SeenPr, now: Date): Promise<ChangeStep> {
  const at = { repo: change.repo, app: change.app, scope: change.scope };

  // Someone asked for changes: it was stopped. Lower the level.
  if (pr.reviewDecision === 'CHANGES_REQUESTED') {
    const lower = await lowerLevel(db, at, `alguien pidió cambios en el pull request #${pr.number}`);
    await save(db, { ...change, stoppedAt: now.toISOString() });
    await say(pr.number, `Lo frenaron: ya no se aprueba solo${lower ? `, y ${change.scope} de ${change.app} bajó a «${LEVEL_NAME[lower]}»` : ''}.`);

    return 'stopped';
  }

  if (change.approvedSha === pr.headRefOid) return 'none';

  // What its review couldn't fix counts, so it ends first.
  if (!(await reviewEnded(pr))) return 'reviewing';

  const gated = change.gatedSha === pr.headRefOid;
  const held = gated && change.reasons.length > 0;
  // The diff's gates once per head; the review's every time: it may have been asked for again on the same one.
  const onDiff = gated ? change.reasons : (await gate(technical, change.level, pr.number)).reasons;
  const reasons = held ? onDiff : [...onDiff, ...(await unfixedOn(db, change.repo, pr))];
  if (reasons.length > 0) {
    if (!held) {
      await save(db, { ...change, gatedSha: pr.headRefOid, reasons });
      await say(pr.number, `Queda para revisión: ${reasons.join('; ')}.`);
    }

    return 'fallback';
  }

  const until = change.until ? new Date(change.until) : null;
  if (change.level === 'tacit' && (!until || now < until)) {
    if (!until) {
      const waitMs = await tacitWindowOf(db, at);
      await save(db, { ...change, gatedSha: pr.headRefOid, reasons: [], until: new Date(now.getTime() + waitMs).toISOString() });
      await say(
        pr.number,
        `Pasó los controles (${change.scope}, ${LEVEL_NAME.tacit}): si nadie pide cambios en ${hours(waitMs)}, se aprueba y se mergea solo.`,
      );
    } else if (!gated) await save(db, { ...change, gatedSha: pr.headRefOid, reasons: [] });

    return 'window';
  }

  await recordOwnApproval(pr.number, { sha: pr.headRefOid, by: 'ronin', at: now.toISOString() });
  await save(db, { ...change, gatedSha: pr.headRefOid, reasons: [], approvedSha: pr.headRefOid });
  log.info(`autonomía: el pull request #${pr.number} pasó los controles; ronin lo aprueba (${LEVEL_NAME[change.level]})`);

  return 'approved';
}

// Merged without a review in shadow: the person let it go, which agrees
// when ronin would have too.
export async function settleShadowOnMerge(pr: number): Promise<void> {
  const db = autonomyDb();
  const change = await changeAutonomyOf(db, activeRepo().productRepo, pr);
  if (!change || change.level !== 'shadow' || change.agreed !== null || change.wouldRelease === null) return;

  await save(db, { ...change, agreed: change.wouldRelease });
}

// The shadow cases of the works' changes, next to the portal's requests.
export async function changeShadows(db: Db, repos: string[]): Promise<Array<Shadowed & { repo: string }>> {
  if (!repos.length) return [];
  const rows = await db
    .selectFrom('change_autonomy')
    .select(['repo', 'pr', 'app', 'scope', 'agreed'])
    .where('repo', 'in', repos)
    .where('level', '=', 'shadow')
    .where('would_release', 'is not', null)
    .execute();

  return rows.flatMap((r) =>
    SCOPES.includes(r.scope as Scope)
      ? [{ repo: r.repo, app: r.app, scope: r.scope as Scope, pr: r.pr, ...(r.agreed !== null ? { agreed: r.agreed } : {}) }]
      : [],
  );
}
