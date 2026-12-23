import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemRef } from '../types.js';

// Actualizar (#1293): reads the item again and corrects the model.
const calls = vi.hoisted(() => [] as string[]);
const read = vi.hoisted(() => ({ error: undefined as string | undefined }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('../freshness.js', () => ({ expireItem: (_repo: string, numbers: number[]) => void calls.push(`expire ${numbers.join(',')}`) }));
vi.mock('../github.js', () => ({ expireGithub: () => void calls.push('list') }));
vi.mock('../detail.js', async (importOriginal) => ({
  refIssue: (await importOriginal<typeof import('../detail.js')>()).refIssue,
  expireWorkDetails: (id: string) => void calls.push(`expire ${id}`),
  itemDetail: async () => read,
}));
const get = async (ref: { id: string }) => ({ ref, title: 'El total' });
vi.mock('@platform/integrations/registry/numbered-issues.js', () => ({
  trackerNumbered: async () => ({ issues: { get }, ref: (n: number) => ({ id: `#${n}` }) }),
}));
vi.mock('@platform/integrations/registry/registry.js', () => ({ resolveIntegration: async () => ({ get }) }));
vi.mock('@domains/model/ingest.js', () => ({
  applyTracked: async (_db: unknown, _repo: string, ext: { ref: { id: string } }) => void calls.push(`model ${ext.ref.id}`),
}));

const { refreshItem } = await import('../service/refresh.js');
const ENTRY = { productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp/x' };
const wake = vi.fn(async () => undefined);
const refresh = (ref: ItemRef) => refreshItem({ entry: ENTRY, ref }, wake);

beforeEach(() => {
  calls.length = 0;
  read.error = undefined;
  wake.mockClear();
});

describe('Actualizar', () => {
  it('reads an issue and its pull request again, and corrects the model with them', async () => {
    await refresh({ kind: 'issue', number: 4, pr: 12 });

    expect(calls).toEqual(['expire 4,12', 'list', 'model #4']);
    expect(wake).toHaveBeenCalledOnce();
  });

  it("reads another tracker's issue by its own id", async () => {
    await refresh({ kind: 'work', id: 'northwind/ENG-12', key: 'ENG-12', tracker: { connectionId: '1', kind: 'work', id: 'uuid-12' } });

    expect(calls).toEqual(['expire ', 'expire northwind/ENG-12', 'list', 'model uuid-12']);
  });

  it('says why when the integration does not answer, and leaves the model as it was', async () => {
    read.error = 'HTTP 502';

    await expect(refresh({ kind: 'pr', number: 12 })).rejects.toThrow('No se pudo leer de la integración: HTTP 502');
    expect(calls).not.toContain('model #12');
    expect(wake).not.toHaveBeenCalled();
  });
});
