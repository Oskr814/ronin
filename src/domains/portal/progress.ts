import { turnOnAutoMerge } from '../develop/auto-merge.js';
import { noteMergedChange } from '../develop/autonomy/outcomes.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { codeOf, personIdentity } from '@platform/integrations/registry/code-of.js';
import { log } from '@platform/logger.js';
import { teamTo } from '@platform/notify/notifications.js';
import { getUser } from '@domains/access/accounts.js';
import { saveResolved } from '../knowledge/knowledge.js';
import { closedReply, FOLLOWED } from './close-note.js';
import { deciderToken, dropDeciderToken } from './dev-decision.js';
import { closedMail, doneMail, teamPrMail } from './mail.js';
import { sendPortalMails } from './notify.js';
import { addEvent, addRoninMessage, issueName, listRequests, RONINS, updateRequest, type PortalRequest } from './requests.js';
import { requestWorkProgress } from './tracker.js';

// Each request of the active repo, by its work in the model (#838): what
// the model says of it now, not what GitHub or the tracker say. A job runs
// it whenever the model moved a work or a change (apps/api/jobs/scheduler.ts),
// and it does only what changed since the request last saw it.
//   - Approved, or a reported error's small fix (#137): the work's first
//     change is the PR ronin opened. It gets auto-merge (it merges
//     once a dev approves it and CI is green, auto-merge.ts) and the team
//     hears it waits for them; merged, the person hears it goes out in the
//     next release. When the dev who decided chose to deploy it (#353),
//     ronin approves it as them right away, with the account they connected.
//     Closed without merging, it's forgotten: the next change is the one.
//   - The team's (and an approved one the team closed without its PR): when
//     the work ends, the person hears it was solved (done) or that the team
//     decided not to do it for now (discarded).
// Whether ronin approves the PR by itself is the autonomy of its work's
// change (develop/autonomy/changes.ts), at the level its decision fixed.
// A request whose issue was made on GitHub before #838, with no work, isn't
// followed: the team closes it from the tablero.

export const PR_READY_REPLY = 'Ya hice el cambio. Ahora una persona del equipo lo revisa antes de publicarlo; te aviso por correo cuando esté listo.';
export const DONE_REPLY = '¡Listo! El cambio ya está hecho y sale en la próxima actualización de la aplicación.';
export const DEPLOY_READY_REPLY = 'Ya hice el cambio. Sale apenas pasen las pruebas automáticas; te aviso por correo cuando esté listo.';
export const FIX_DEPLOY_REPLY = 'Ya corregí el error. El arreglo sale apenas pasen las pruebas automáticas; te aviso por correo cuando esté listo.';
export const FIX_READY_REPLY =
  'Ya corregí el error. Ahora una persona del equipo revisa el arreglo antes de publicarlo; te aviso por correo cuando esté listo.';
export const FIXED_REPLY = '¡Listo! El error ya está corregido y el arreglo sale en la próxima actualización de la aplicación.';
export const RESOLVED_REPLY = 'El equipo de desarrollo resolvió tu pedido. Si era un cambio en la aplicación, sale en una próxima actualización.';
export const DECLINED_REPLY = 'El equipo de desarrollo revisó tu pedido y decidió no hacerlo por ahora. Si necesitas algo más, puedes enviar un pedido nuevo.';

const CLOSE: Record<'done' | 'resolved' | 'declined', string> = { done: DONE_REPLY, resolved: RESOLVED_REPLY, declined: DECLINED_REPLY };

// The pass reads every request at its start: one that changed meanwhile
// (handed back to ronin, cancelled, its PR seen by another pass) is no
// longer what the pass saw, and is left alone (#402).
const unchanged = (r: PortalRequest, seen: PortalRequest) =>
  r.status === seen.status && r.issue?.number === seen.issue?.number && r.work?.id === seen.work?.id && r.pr === seen.pr;

async function close(request: PortalRequest, status: 'done' | 'resolved' | 'declined'): Promise<void> {
  const closed = await updateRequest(request.number, (r) => {
    if (!unchanged(r, request)) return undefined;
    r.status = status;
    const note = status !== 'done' ? r.closeNote?.text : undefined;
    addRoninMessage(r, note && status !== 'done' ? closedReply(status, note) : status === 'done' && r.bug ? FIXED_REPLY : CLOSE[status]);
    addEvent(r, { kind: 'closed', status });
    return r;
  });
  if (!closed) {
    log.info(`portal: el pedido P-${request.number} cambió mientras se seguía su issue ${issueName(request)}; no lo cierro`);
    return;
  }

  log.info(`portal: el pedido P-${request.number} quedó ${status} (issue ${issueName(request)})`);
  const user = await getUser(closed.userId);
  if (user) await sendPortalMails(closed, [status === 'done' ? doneMail(closed, user, config.portal.url) : closedMail(closed, user, config.portal.url)]);
}

// The paths a request's PR touched, through the repo's code integration.
async function changedPaths(repo: string, pr: number): Promise<string[]> {
  const code = await codeOf(repo);
  const { files } = await code.code.changeFiles(code.change(pr));

  return files.map((f) => f.path);
}

// Its PR merged: the app's bitácora notes what it was about and the files
// it touched (#412), and the autonomy what came of it. A failure only
// costs that line.
async function noteMerged(request: PortalRequest, pr: number): Promise<void> {
  try {
    await saveResolved(request.app, {
      request: request.number,
      summary: request.title,
      files: await changedPaths(request.repo, pr),
      pr,
      mergedAt: new Date().toISOString(),
    });
  } catch (error) {
    log.error(`portal: no se pudo anotar en la bitácora el pedido P-${request.number}`, error);
  }

  await noteMergedChange({
    pr,
    source: 'portal',
    requestNumber: request.number,
    app: request.app,
    ...(request.issue ? { issueNumber: request.issue.number } : {}),
    ...(request.technical ? { proposal: { technical: request.technical.proposal, estimated: request.technical.estimate.scope } } : {}),
  });
}

// The PR of a request a dev chose to deploy (#353), approved as them: then
// auto-merge merges it on green CI. Null when nobody chose that; false when
// they can't write anymore (they logged out, their account was revoked or
// disconnected): the PR waits for an approval like any other. The sealed
// token says they decided it with their session; the approval goes through
// the code integration as their account (personIdentity), and the token
// goes either way.
async function approveAsDecider(request: PortalRequest, pr: number): Promise<boolean | null> {
  if (request.devDecision?.kind !== 'deploy') return null;
  const token = deciderToken(request);
  let ok = false;
  if (token) {
    try {
      const repo = await codeOf(request.repo);
      const as = await personIdentity(request.devDecision.by, repo);
      await repo.code.review(
        repo.change(pr),
        { verdict: 'approve', body: `Aprobado desde el tablero al decidir el pedido P-${request.number} del portal (Aprobar y desplegar).` },
        as,
      );
      ok = true;
      log.info(`portal: el pull request #${pr} del pedido P-${request.number} quedó aprobado a nombre de ${request.devDecision.by}`);
    } catch (error) {
      log.error(`portal: no se pudo aprobar el pull request #${pr} a nombre de ${request.devDecision.by}`, error);
    }
  }

  await dropDeciderToken(request.number);

  return ok;
}

// The PR ronin opened for it: auto-merge on, the person and the team hear it.
// Its link is read first: failing, nothing is done and the next pass tries again.
async function opened(request: PortalRequest, pr: number): Promise<void> {
  const code = await codeOf(request.repo);
  const { url } = await code.code.getChange(code.change(pr));
  await turnOnAutoMerge(pr, null);
  const approved = await approveAsDecider(request, pr);
  const updated = await updateRequest(request.number, (r) => {
    if (!unchanged(r, request)) return undefined;
    r.pr = pr;
    addEvent(r, { kind: 'pr', number: pr });
    if (approved !== null) addEvent(r, { kind: 'pr-approved', number: pr, by: r.devDecision!.by, ok: approved });
    addRoninMessage(r, approved ? (r.status === 'fixing' ? FIX_DEPLOY_REPLY : DEPLOY_READY_REPLY) : r.status === 'fixing' ? FIX_READY_REPLY : PR_READY_REPLY);
    return r;
  });
  if (!updated) return;

  log.info(`portal: el pedido P-${request.number} tiene el pull request #${pr}, con auto-merge`);
  await sendPortalMails(updated, [{ ...teamPrMail(updated, await getUser(updated.userId), await teamTo('pedido-revisar'), url), team: true }]);
}

// One request, by what its work is now. Returns whether it moved.
async function step(request: PortalRequest): Promise<boolean> {
  const seen = await requestWorkProgress(getDb(), request.work!, request.repo);
  if (!seen) return false;

  if (RONINS.includes(request.status)) {
    const known = request.pr !== undefined ? seen.changes.find((c) => c.pr === request.pr) : undefined;
    if (known?.state === 'merged') {
      await close(request, 'done');
      await noteMerged(request, known.pr);

      return true;
    }
    if (known?.state === 'closed') {
      // Closed without merging: whatever change the work has next is the one.
      await updateRequest(request.number, (r) => {
        if (!unchanged(r, request)) return;
        addEvent(r, { kind: 'pr-closed', number: request.pr! });
        delete r.pr;
      });
      log.info(`portal: el pull request #${request.pr} del pedido P-${request.number} se cerró sin merge`);

      return true;
    }
    if (known) return false;

    const change = seen.changes.find((c) => c.state !== 'closed');
    if (change) {
      await opened(request, change.pr);

      return true;
    }
  }

  if (seen.state !== 'done' && seen.state !== 'discarded') return false;
  await close(request, seen.state === 'discarded' ? 'declined' : RONINS.includes(request.status) ? 'done' : 'resolved');

  return true;
}

const followed = (r: PortalRequest) => FOLLOWED.includes(r.status) && r.work !== undefined;

// The repos with a request still followed.
export async function followedRepos(): Promise<string[]> {
  return [...new Set((await listRequests()).filter(followed).map((r) => r.repo))];
}

// Every request of the active repo still followed. Returns how many moved.
export async function syncRequestProgress(): Promise<number> {
  const repo = activeRepo().productRepo;
  const requests = (await listRequests()).filter((r) => r.repo === repo && followed(r));
  let moved = 0;
  for (const request of requests) {
    try {
      if (await step(request)) moved++;
    } catch (error) {
      log.error(`portal: no se pudo seguir el pedido P-${request.number} (issue ${issueName(request)})`, error);
    }
  }

  return moved;
}
