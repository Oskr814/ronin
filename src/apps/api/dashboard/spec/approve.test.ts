import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import type { SpecSession } from '@domains/spec/store.js';

const approveLocalSpec = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@domains/spec/approve.js', async () => {
  const actual = await vi.importActual<typeof import('@domains/spec/approve.js')>('@domains/spec/approve.js');
  return { ...actual, approveLocalSpec: (...args: unknown[]) => approveLocalSpec(...args) };
});
const enqueue = vi.fn(async (..._args: unknown[]) => 'job-1');
vi.mock('@apps/api/jobs/store.js', () => ({ enqueue: (...args: unknown[]) => enqueue(...args) }));
vi.mock('@domains/chat/actions/store.js', () => ({ settleCards: async () => {} }));
vi.mock('@platform/events/changes.js', () => ({ notifyChange: () => {} }));
vi.mock('@apps/api/dashboard/items/service.js', () => ({ itemContext: async () => null }));

const { approveSpec } = await import('./approve.js');
const { ApproveRefused } = await import('@domains/spec/approve.js');

const REPO = 'northwind/shoppingcart';
const session = { id: 's1', repo: REPO, issue: '41', item: `${REPO}#41`, issueKey: `${REPO}#41` } as SpecSession;
const db = {} as Db;
const access = (acciones: boolean): Access => ({
  admin: false,
  repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: true, acciones, desplegar: false } }],
});

describe('Aprobar el spec, from its page or a card of the chat (#1141)', () => {
  beforeEach(() => {
    approveLocalSpec.mockClear();
    enqueue.mockClear();
  });

  it("puts the repo's tick in the queue, so its work starts now and not on the next scheduled one", async () => {
    // Act
    await approveSpec(db, { login: 'ana-dev', access: access(true) }, session);

    // Assert
    expect(approveLocalSpec).toHaveBeenCalledWith(db, session, 'ana-dev');
    expect(enqueue).toHaveBeenCalledWith(db, 'tick', { repo: REPO, dedupeKey: `tick:${REPO}` });
  });

  it('refuses whoever has no permission for actions, and says why it could not be approved', async () => {
    // Arrange
    approveLocalSpec.mockRejectedValueOnce(new ApproveRefused('ronin está respondiendo'));

    // Act
    const denied = approveSpec(db, { login: 'ana-dev', access: access(false) }, session);
    const refused = approveSpec(db, { login: 'ana-dev', access: access(true) }, session);

    // Assert
    await expect(denied).rejects.toMatchObject({ status: 403 });
    await expect(refused).rejects.toMatchObject({ status: 409, message: 'No se pudo aprobar: ronin está respondiendo.' });
    expect(enqueue).not.toHaveBeenCalled();
  });
});
