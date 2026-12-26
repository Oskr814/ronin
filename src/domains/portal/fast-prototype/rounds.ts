import { decideHint } from '../classify.js';
import { addRoninMessage, getRequest, restoreProposed, roundsSinceRedirect, updateUnlessClosed } from '../requests.js';
import { currentTurn } from '../turn-context.js';
import type { PortalRequest } from '../types.js';
import { openMaker, type PageMade } from './maker.js';
import { readPage, withPoints, writePage } from './pages.js';

// A round of a request asked in the dashboard (#1467): its prototype as a
// page in HTML and CSS, from the one before when there's one. The rest
// (the tries, the quota, the emails, what goes to the team) is
// prototype.ts's, the same as the portal's.

export async function drawPage(request: PortalRequest, round: number): Promise<PortalRequest | undefined> {
  const n = request.number;
  const from = await readPage(request, request.prototypes?.at(-1));
  const turn = currentTurn();
  const maker = await openMaker(request, {
    ...(from !== undefined ? { from } : {}),
    ...(turn ? { signal: turn.over.signal, onStep: turn.onStep } : {}),
    now: async () => (await getRequest(n)) ?? request,
  });
  try {
    const made = await maker.make({
      instruction: request.verdict?.instruction ?? request.verdict?.proposal ?? '',
      byTeam: Boolean(request.redirects?.length) && roundsSinceRedirect(request) === 0,
      ...(request.verdict?.findings ? { findings: request.verdict.findings } : {}),
    });

    return await deliverPage(n, round, made);
  } finally {
    await maker.close();
  }
}

export async function deliverPage(n: number, round: number, made: PageMade, now = new Date()): Promise<PortalRequest | undefined> {
  const html = made.html === null ? null : await writePage(n, round, made.html);

  return updateUnlessClosed(n, (r) => {
    const last = r.prototypes?.at(-1);
    delete r.worker;
    // Nothing to decide on yet: they say whether what was offered instead is right.
    if (html === null && !last?.html) {
      r.status = 'asking';
      addRoninMessage(r, made.said, now);
      return;
    }

    r.status = 'proposed';
    // It left the page as it was, and says why: what was proposed before is
    // what's still on screen to decide on, not what they asked now.
    if (html === null) {
      restoreProposed(r);
      if (last) last.team = withPoints(last, made.team);
      addRoninMessage(r, made.said || 'Ese cambio no se hizo: el prototipo queda como estaba.', now);
      return;
    }

    const shown = roundsSinceRedirect(r) + 1;
    const messageId = addRoninMessage(r, `${made.said || 'Así quedaría el cambio.'}\n\n${decideHint(shown, { inDashboard: r.inDashboard, page: true })}`, now);
    (r.prototypes ??= []).push({
      round,
      summary: made.said,
      team: withPoints(last, made.team),
      html,
      version: 1,
      ...(r.verdict ? { proposed: { verdict: r.verdict, ...(r.technical ? { technical: r.technical } : {}) } } : {}),
      messageId,
      at: now.toISOString(),
    });
  });
}
