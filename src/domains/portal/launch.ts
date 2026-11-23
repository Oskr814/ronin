import { trackedWorker } from '@platform/workers/tracked.js';
import { repoQuotaOut } from '@platform/quotas/gate.js';
import { needsIssue } from './issue.js';
import { addEvent, listRequests, updateRequest, type PortalRequest } from './requests.js';

// The worker that reads a request and draws its prototype (worker.ts), its
// pid noted on the request so the tick can tell when it died and launch
// another: a request still 'thinking', 'minor' (its prototype on the way),
// 'reproducing' (#137), or approved or the team's without its issue yet,
// whose worker is gone (the server restarted mid-launch, the runner
// rebooted). `by`: who launched it, for the request's activity (#132).
export const TRACKER_RETRY_MS = 60 * 60_000;

// The last try at opening its issue found the tracker's quota out, less than
// an hour ago.
export function trackerQuotaOut(r: PortalRequest, now = Date.now()): boolean {
  const last = r.events?.at(-1);

  return last?.kind === 'failed' && last.code === 'quota_exhausted' && now - Date.parse(last.at) < TRACKER_RETRY_MS;
}

const worker = trackedWorker({
  name: 'domains/portal/worker',
  area: 'portal',
  subject: (n) => `el pedido P-${n}`,
  list: listRequests,
  pending: (r) => r.status === 'thinking' || r.status === 'minor' || r.status === 'reproducing' || needsIssue(r),
  // Its issue needs no agent, but its tracker may have a quota of its own:
  // one that ran out (Linear's plan) is tried again once an hour, not on
  // every tick. The rest wait for the agent's quota (#508).
  waitsForQuota: async (r) => (needsIssue(r) ? trackerQuotaOut(r) : await repoQuotaOut(r.repo)),
  noteLaunch: (n, pid, by) =>
    updateRequest(n, (r) => {
      r.worker = { pid, since: new Date().toISOString() };
      addEvent(r, { kind: 'worker', by, pid });
    }),
});

export const launchPortalWorker = worker.launch;
export const sweepPortalRequests = worker.sweep;
