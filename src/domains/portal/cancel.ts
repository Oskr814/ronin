import { signedAs } from '@platform/integrations/contract/signature.js';
import { log } from '@platform/logger.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { cancelComment } from './issue.js';
import { addEvent, addRoninMessage, CANCELLABLE, getRequest, hasIssue, issueName, RequestError, updateRequest, type PortalRequest } from './requests.js';
import { closeRequestWork, legacyIssue, requestWorkTaken } from './tracker.js';

// The person cancels a request (#114) while nobody took it: before or while
// ronin reads it, around its prototype, or once it's the team's while its
// issue is still unassigned (that issue closes as not planned, saying so).
// Approved, its issue is ronin's: it can't be cancelled anymore. A worker
// still running on it finishes and leaves it as it is
// (updateUnlessClosed). Who took the issue is asked before answering; closing
// it (three calls to GitHub, over two seconds, #411) happens after. A work
// of another tracker (#501, B7d) is taken when someone was assigned to it
// or it was delegated; cancelled, it's discarded in the model.

export const CANCELLED_REPLY = 'Cancelaste este pedido. Si necesitas algo más, puedes enviar uno nuevo cuando quieras.';
export const TAKEN = 'Alguien del equipo ya tomó este pedido, así que no se puede cancelar desde aquí.';
const NOT_ANYMORE = 'Este pedido ya no se puede cancelar.';

// Someone is assigned to a request's GitHub issue from before #838.
async function legacyIssueTaken(repo: string, number: number): Promise<boolean> {
  const { issues, ref } = await legacyIssue(repo, number);

  return (await issues.get(ref)).assignee !== null;
}

// That issue closes as not planned, saying why first, as the connection
// (signed in a personal install). Already closed, nothing.
async function closeLegacyIssue(request: PortalRequest, text: string): Promise<void> {
  const { issues, ref } = await legacyIssue(request.repo, request.issue!.number);
  if ((await issues.get(ref)).status === 'closed') return;

  await issues.comment(ref, signedAs(issues.actor, text), `portal:P-${request.number}:cancel`);
  await issues.close(ref, 'not_planned', null);
}

export async function cancelRequest(n: number, entries: () => Promise<RepoEntry[]>): Promise<PortalRequest> {
  const request = await getRequest(n);
  if (!request || !CANCELLABLE.includes(request.status)) throw new RequestError(NOT_ANYMORE);
  const entry = hasIssue(request) ? (await entries()).find((e) => e.productRepo === request.repo) : undefined;
  if (hasIssue(request)) {
    if (!entry) throw new RequestError(NOT_ANYMORE);
    await withActiveRepo(entry, async () => {
      const taken = request.work ? await requestWorkTaken(request.work) : await legacyIssueTaken(request.repo, request.issue!.number);
      if (taken) throw new RequestError(TAKEN);
    });
  }
  const cancelled = await updateRequest(n, (r) => {
    if (!CANCELLABLE.includes(r.status)) throw new RequestError(NOT_ANYMORE);
    r.status = 'cancelled';
    addEvent(r, { kind: 'cancelled' });
    delete r.worker;
    addRoninMessage(r, CANCELLED_REPLY);
    return r;
  });
  log.info(`portal: la persona canceló el pedido P-${n}`);
  if (hasIssue(request) && entry) {
    const issue = issueName(request);
    const work = request.work;
    void withActiveRepo(entry, () => (work ? closeRequestWork(work, 'discarded', cancelComment(n), null) : closeLegacyIssue(request, cancelComment(n))))
      .then(() => log.info(`portal: issue ${issue} del pedido P-${n} cerrado`))
      .catch((error) => log.error(`portal: no se pudo cerrar el issue ${issue} del pedido cancelado P-${n}`, error));
  }
  return cancelled;
}
