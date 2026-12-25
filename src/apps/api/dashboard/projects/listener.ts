import { getDb } from '@platform/db/db.js';
import type { EventHub } from '@platform/events/bus.js';
import { log } from '@platform/logger.js';
import { getGroup } from '@domains/model/groups/store.js';
import { ORDER_EVENT } from '@domains/ordering/read.js';
import type { Wake } from '../items/types.js';
import { wakeGroup } from './delegate.js';

// The order of a group is known (#1146): what doesn't wait for another
// starts now, and not on the next tick, which would take it anyway.
export function startOrderListener(hub: EventHub | null, { wake }: { wake: Wake }): void {
  hub?.subscribe((event) => {
    if (event.type !== ORDER_EVENT || typeof event.number !== 'number') return;

    void getGroup(getDb(), event.number)
      .then((group) => (group?.state === 'ready' && !group.preview ? wakeGroup(group, wake) : undefined))
      .catch((error) => log.error(`orden: no se pudo arrancar el grupo ${event.number}; lo toma el próximo tick`, error));
  });
}
