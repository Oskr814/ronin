import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { getPrFileStatuses, getPullRequestStatus } from '@platform/github/github.js';
import { log } from '@platform/logger.js';
import { recordOwnApproval } from '@platform/state/local-state.js';
import { readZones } from '@platform/agents/zones.js';
import { gateOf } from '../autonomy/gate.js';
import { autonomyDb, goesAlone, LEVEL_NAME, levelOf, lowerLevel, tacitWindowOf } from '../autonomy/levels.js';
import { devDecide } from './dev-decision.js';
import { addEvent, getRequest, shownPrototype, updateRequest, type PortalRequest } from './requests.js';

// A portal request by the autonomy of its app and scope (#739), from the
// moment the person approves the proposal. Review: a dev decides, as
// before. Shadow: as before, noting whether ronin would have let it go.
// Tacit or free: ronin decides it itself; once its PR is there, the gates
// on the diff (autonomy/gate.ts) say whether it goes on alone or back to a
// dev's review. Free approves it in ronin when they pass; tacit waits its
// scope's window first (fixed when it starts), and someone stopping it in
// that time lowers the level.
// Without a database, everything is as before.

// Right after the person approved: true when ronin decided it itself (no
// dev is asked).
export async function autonomyOnApproval(n: number, launch: (n: number) => Promise<void>): Promise<boolean> {
  const db = autonomyDb();
  const request = await getRequest(n);
  const estimate = request?.technical?.estimate;
  if (!db || !request || request.status !== 'awaiting-dev' || request.bug || !estimate) return false;
  const level = await levelOf(db, { repo: request.repo, app: request.app, scope: estimate.scope });
  // What ronin left for the dev to decide before approving: with any, it
  // can't go on by itself, whatever the level.
  const open = openPoints(request);
  if (level === 'shadow') {
    const at = new Date();
    await updateRequest(n, (r) => {
      r.shadow = { scope: estimate.scope, wouldRelease: estimate.scope !== 'A4' && !open, at: at.toISOString(), ...(open ? { points: open } : {}) };
      addEvent(
        r,
        {
          kind: 'autonomy',
          step: 'shadow',
          level,
          text: r.shadow.wouldRelease ? 'ronin lo habría hecho solo' : `ronin lo habría dejado al equipo${open ? `: ${pointsText(open)}` : ''}`,
        },
        at,
      );
    });

    return false;
  }
  if (!goesAlone(level) || estimate.scope === 'A4') return false;
  if (open) {
    await updateRequest(n, (r) => addEvent(r, { kind: 'autonomy', step: 'fallback', level, text: `queda para un dev: ${pointsText(open)}` }));

    return false;
  }
  await updateRequest(n, (r) => addEvent(r, { kind: 'autonomy', step: 'alone', level, text: `${estimate.scope}, ${LEVEL_NAME[level]}` }));
  await devDecide(n, { decision: 'review', by: 'ronin', autonomy: level as 'tacit' | 'free' }, launch);
  log.info(`portal: P-${n} sigue sin un dev (${estimate.scope}, ${level})`);

  return true;
}

// How many points of «Antes de aprobar» the prototype or the reproduction
// left for the dev (team.decide, #413); 0 when none.
const openPoints = (r: PortalRequest): number => (r.bug ? r.bug.reproductions.at(-1) : shownPrototype(r))?.team?.decide.length ?? 0;
const pointsText = (n: number) => (n === 1 ? 'hay un punto para decidir antes de aprobar' : `hay ${n} puntos para decidir antes de aprobar`);

// Each pass over a request ronin decided itself whose PR is open: the gates
// on its head, the tacit window, the approval in ronin, or a person who
// stopped it. Returns what it did, for the log and the tests.
export async function autonomyStep(
  request: PortalRequest,
  now = new Date(),
  seen?: Awaited<ReturnType<typeof getPullRequestStatus>>,
): Promise<'none' | 'fallback' | 'window' | 'approved' | 'stopped'> {
  const kind = request.devDecision?.autonomy;
  const db = autonomyDb();
  if (!kind || !request.pr || !request.technical || request.autonomy?.stopped || !db) return 'none';
  const entry = activeRepo();
  const pr = seen ?? (await getPullRequestStatus(request.pr));
  if (pr.state !== 'OPEN') return 'none';
  const at = { repo: request.repo, app: request.app, scope: request.technical.estimate.scope };

  // Someone asked for changes on a tacit one: it was stopped. Lower the level.
  if (pr.reviewDecision === 'CHANGES_REQUESTED') {
    const lower = await lowerLevel(db, at, `alguien pidió cambios en el pull request #${request.pr} (P-${request.number})`);
    await updateRequest(request.number, (r) => {
      r.autonomy = { ...r.autonomy, stopped: now.toISOString() };
      addEvent(r, { kind: 'autonomy', step: 'stopped', text: lower ? `bajó a «${LEVEL_NAME[lower]}»` : 'lo frenaron' }, now);
    });

    return 'stopped';
  }
  if (request.autonomy?.approvedSha === pr.headRefOid) return 'none';
  const gated = request.autonomy?.gatedSha === pr.headRefOid;
  const gate = gated
    ? { pass: !request.autonomy?.reasons?.length, reasons: request.autonomy?.reasons ?? [] }
    : gateOf({
        estimated: request.technical.estimate.scope,
        proposal: request.technical.proposal,
        level: kind,
        files: await getPrFileStatuses(request.pr),
        zones: await readZones(entry.productRepoPath, entry.worktreeBaseRef ?? config.worktreeBaseRef),
      });
  if (!gate.pass) {
    if (!gated)
      await updateRequest(request.number, (r) => {
        r.autonomy = { ...r.autonomy, gatedSha: pr.headRefOid, reasons: gate.reasons };
        addEvent(r, { kind: 'autonomy', step: 'fallback', text: `pasa a revisión: ${gate.reasons.join('; ')}` }, now);
      });

    return 'fallback';
  }
  const until = request.autonomy?.until ? new Date(request.autonomy.until) : null;
  if (kind === 'tacit' && (!until || now < until)) {
    const waitMs = until ? 0 : await tacitWindowOf(db, at);
    if (!until || !gated)
      await updateRequest(request.number, (r) => {
        const ends = r.autonomy?.until ?? new Date(now.getTime() + waitMs).toISOString();
        r.autonomy = { ...r.autonomy, gatedSha: pr.headRefOid, reasons: [], until: ends };
        addEvent(r, { kind: 'autonomy', step: 'window', text: `se mergea solo desde ${ends} si nadie lo frena` }, now);
      });

    return 'window';
  }
  await recordOwnApproval(request.pr, { sha: pr.headRefOid, by: 'ronin', at: now.toISOString() });
  await updateRequest(request.number, (r) => {
    r.autonomy = { ...r.autonomy, gatedSha: pr.headRefOid, reasons: [], approvedSha: pr.headRefOid };
    addEvent(r, { kind: 'autonomy', step: 'approved', text: `aprobado en ronin (${LEVEL_NAME[kind]})` }, now);
  });
  log.info(`portal: P-${request.number} pasó los controles; ronin aprueba el pull request #${request.pr}`);

  return 'approved';
}
