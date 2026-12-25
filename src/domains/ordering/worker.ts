// The order of one group of issues worked out by ronin, in its own process
// (#1146): started when they're delegated or previewed, or by the tick when
// the one before died. It takes a slot like any other agent run, and holds
// the group's lock, so two workers never read the same one.
import { concurrencyFor } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { tryLockResource, unlockResource, withSlots } from '@platform/locks/locks.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { noted } from '@platform/workers/tracked.js';
import { failOrder, getGroup, noteWorker } from '@domains/model/groups/store.js';
import { ORDER_EVENT, readOrder } from './read.js';

const { number } = workerRequest<{ number?: number }>();

async function main(): Promise<void> {
  const group = number ? await getGroup(getDb(), number) : null;
  if (!group || group.state !== 'reading') return;

  await withProductRepo(group.repo, async () => {
    const resource = `order-${group.number}`;
    if (!(await tryLockResource(resource))) return;
    try {
      await noteWorker(getDb(), group.number, noted(process.pid));
      await withSlots('order-issues', concurrencyFor(), {}, () => readOrder(group.number), `orden de ${group.items.length} issues`);
      publishQuietly(getDb(), { type: ORDER_EVENT, repo: group.repo, number: group.number });
    } finally {
      await unlockResource(resource);
    }
  });
}

runWorker(`order-worker ${number}`, main, async (error) => {
  if (number) await failOrder(getDb(), number, (error as Error).message);
});
