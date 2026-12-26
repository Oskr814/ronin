import { log } from '@platform/logger.js';
import { autonomyDb, goesAlone, LEVEL_NAME, levelOf } from '../develop/autonomy/levels.js';
import { devDecide } from './dev-decision.js';
import { leftToTeam } from './interview.js';
import { addEvent, getRequest, shownPrototype, updateRequest, type PortalRequest } from './requests.js';

// A portal request by the autonomy of its app and scope (#739), from the
// moment the person approves the proposal. Review: a dev decides, as
// before. Shadow: as before, noting whether ronin would have let it go.
// Tacit or free: ronin decides it itself. Its work keeps that level (#838),
// and once its PR is there it goes as any work's change
// (develop/autonomy/changes.ts): the gates on the diff say whether it goes
// on alone or back to a dev's review; free approves it in ronin when they
// pass; tacit waits its scope's window first, and someone stopping it in
// that time lowers the level.

// Right after the person approved: true when ronin decided it itself (no
// dev is asked).
export async function autonomyOnApproval(n: number, launch: (n: number) => Promise<void>): Promise<boolean> {
  const db = autonomyDb();
  const request = await getRequest(n);
  const estimate = request?.technical?.estimate;
  if (!request || request.status !== 'awaiting-dev' || request.bug || !estimate) return false;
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
// left for the dev (team.decide, #413), and the questions the person didn't
// answer (#1467); 0 when none.
const openPoints = (r: PortalRequest): number => ((r.bug ? r.bug.reproductions.at(-1) : shownPrototype(r))?.team?.decide.length ?? 0) + leftToTeam(r).length;
const pointsText = (n: number) => (n === 1 ? 'hay un punto para decidir antes de aprobar' : `hay ${n} puntos para decidir antes de aprobar`);
