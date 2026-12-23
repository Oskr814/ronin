import { client, ok } from '@apps/dashboard/src/api.js';
import { reread } from '@apps/dashboard/src/shell/hooks.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';

// Actualizar (#1293): ronin reads the issue and its pull request again, now.
// Without a dialog: it writes nothing anywhere. Returns what to say.
export async function refreshFromSource(id: string): Promise<string> {
  try {
    await ok(client.api.items[':id'].actions.$post({ param: itemParam(id), json: { action: 'refresh' } }));
    await reread(id);

    return 'Actualizado con lo que hay ahora.';
  } catch (error) {
    return `No se pudo actualizar: ${(error as Error).message}`;
  }
}
