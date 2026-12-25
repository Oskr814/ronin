import { getDb } from '@platform/db/db.js';
import { repoQuotaOut } from '@platform/quotas/gate.js';
import { noted, trackedWorker } from '@platform/workers/tracked.js';
import { forgetPreviews, noteWorker, readingGroups } from '@domains/model/groups/store.js';

// The worker that works out the order of a group (worker.ts, #1146), its pid
// noted on it so the tick can tell when it died and launch another.
const worker = trackedWorker({
  name: 'domains/ordering/worker',
  area: 'orden',
  subject: (n) => `el grupo ${n}`,
  list: () => readingGroups(getDb()),
  pending: () => true,
  waitsForQuota: (group) => repoQuotaOut(group.repo),
  noteLaunch: (n, pid) => noteWorker(getDb(), n, noted(pid)),
});

export const launchOrderWorker = worker.launch;

// The tick's: a group still to read without its worker, and the previews nobody delegated.
export async function sweepOrders(): Promise<void> {
  await forgetPreviews(getDb());
  await worker.sweep();
}
