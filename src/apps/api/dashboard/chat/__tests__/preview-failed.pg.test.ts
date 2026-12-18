import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { createCommand, finishCommand } from '@platform/commands/store.js';
import type { Access } from '@domains/access/types.js';
import { findConversation, listMessages } from '@domains/chat/store.js';
import { renderPreviewFailed, renderPreviewUpdateFailed } from '@domains/previews/preview/replies.js';

// A preview that didn't come up (#1082), on a real database: ronin says so
// once in its PR's conversation, which is its issue's, with why and the
// log; Volver a intentar asks for it again as the page does, and only once.

const REPO = 'northwind/shoppingcart';
let db: Db | null = null;
let pr = 40;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }],
}));
// The PR is the one of the issue numbered a thousand more.
vi.mock('@apps/api/dashboard/items/github.js', () => ({
  repoGithub: async () => ({ issues: [], prs: [{ number: pr, headRefName: 'arreglo', fork: false }], prIssue: { [pr]: pr + 1000 }, closedBy: {} }),
}));
const acts = vi.hoisted(() => ({ itemActionFor: vi.fn(async () => ({ ok: true })) }));
vi.mock('@apps/api/dashboard/items/service/acts.js', () => acts);

const { failureFrom, notePreviewFailed } = await import('../preview-failed.js');
const { chatRoutes } = await import('../routes.js');

const access: Access = {
  admin: false,
  repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } }],
};

function failure(lines: number): Error {
  const log = Array.from({ length: lines }, (_, i) => `línea ${i + 1} del log`).join('\n');

  return new Error(`pnpm install no pudo bajar un paquete\n${log}`);
}

async function failed(kind: string, error: string, app?: string): Promise<string> {
  const { command } = await createCommand(db!, { repo: REPO, number: pr, kind, requestedBy: 'persona', ...(app ? { args: { app } } : {}) });
  await finishCommand(db!, command.id, { error });

  return command.id;
}

async function messagesOf(issue: number) {
  const conversation = await findConversation(db!, { item: `${REPO}#${issue}`, kind: 'issue', related: [] });

  return { conversation, messages: conversation ? (await listMessages(db!, conversation.id, 'persona')).messages : [] };
}

const retry = (conversation: string, n: number) =>
  chatRoutes().request(`/${conversation}/messages/${n}/retry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, {
    session: { login: 'persona', token: 't' },
    access,
  } as never);

describe('failureFrom', () => {
  it('takes why and the log out of what the worker wrote', () => {
    // Arrange
    const text = renderPreviewFailed(failure(3));

    // Act
    const got = failureFrom(text);

    // Assert
    expect(got).toEqual({ why: 'pnpm install no pudo bajar un paquete', log: ['línea 1 del log', 'línea 2 del log', 'línea 3 del log'] });
  });

  it('takes why from an update that left the preview down, and no log when there was none', () => {
    // Arrange
    const text = renderPreviewUpdateFailed(new Error('el puerto 3000 no respondió'));

    // Act
    const got = failureFrom(text);

    // Assert
    expect(got).toEqual({ why: 'el puerto 3000 no respondió', log: [] });
  });
});

describe.skipIf(!TEST_DATABASE_URL)('a preview that failed, in the chat', () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    pr++;
  });

  it('says so once in its issue’s conversation, with why and the log', async () => {
    // Arrange
    const id = await failed('preview', renderPreviewFailed(failure(4)), 'web');

    // Act
    await notePreviewFailed(id);
    await notePreviewFailed(id);

    // Assert
    const { messages } = await messagesOf(pr + 1000);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ kind: 'ronin', status: 'done', text: 'La preview no levantó: pnpm install no pudo bajar un paquete' });
    expect(messages[0]!.event).toEqual({
      code: 'preview-failed',
      data: { command: id, item: `${REPO}#${pr}`, app: 'web', why: 'pnpm install no pudo bajar un paquete', log: expect.arrayContaining(['línea 4 del log']) },
    });
  });

  it('says an update left it down', async () => {
    // Arrange
    const id = await failed('preview-update', renderPreviewUpdateFailed(failure(1)));

    // Act
    await notePreviewFailed(id);

    // Assert
    const { messages } = await messagesOf(pr + 1000);
    expect(messages[0]!.text).toBe('La preview no se pudo actualizar y quedó abajo: pnpm install no pudo bajar un paquete');
  });

  it('says nothing for another command, or one that didn’t fail', async () => {
    // Arrange
    const other = await failed('review', 'no se pudo');
    const { command } = await createCommand(db!, { repo: REPO, number: pr, kind: 'preview', requestedBy: 'persona' });
    await finishCommand(db!, command.id);

    // Act
    await notePreviewFailed(other);
    await notePreviewFailed(command.id);

    // Assert
    expect((await messagesOf(pr + 1000)).conversation).toBeNull();
  });

  it('asks for it again as the page does, once, and the message keeps who did', async () => {
    // Arrange
    await notePreviewFailed(await failed('preview', renderPreviewFailed(failure(2)), 'web'));
    const { conversation, messages } = await messagesOf(pr + 1000);
    const n = messages[0]!.n;

    // Act
    const first = await retry(conversation!.id, n);
    const second = await retry(conversation!.id, n);

    // Assert
    expect(first.status).toBe(200);
    expect(acts.itemActionFor).toHaveBeenCalledTimes(1);
    expect(acts.itemActionFor).toHaveBeenCalledWith(expect.objectContaining({ access }), `${REPO}#${pr}`, { action: 'preview', app: 'web' }, undefined);
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: string }).error).toBe('Ya la volvió a intentar persona.');
    const kept = (await messagesOf(pr + 1000)).messages[0]!;
    expect(kept.event?.data).toMatchObject({ retriedBy: 'persona' });
  });

  it('refuses a message that isn’t a failed preview', async () => {
    // Arrange
    await notePreviewFailed(await failed('preview', renderPreviewFailed(failure(1))));
    const { conversation } = await messagesOf(pr + 1000);

    // Act
    const res = await retry(conversation!.id, 99);

    // Assert
    expect(res.status).toBe(404);
    expect(acts.itemActionFor).not.toHaveBeenCalled();
  });
});
