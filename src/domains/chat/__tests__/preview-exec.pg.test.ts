import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionRefused } from '@platform/actions/catalog.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { addMessage, openConversation } from '../store.js';
import { startChatActions, type ChatActions } from '../actions/session.js';

// app.exec from an item's chat, as the agent runs it (bin/ronin-act): on the
// preview the page offered, and only in an item's chat. What the preview
// checks before running it, in previews/__tests__/exec.test.ts.

const execFileAsync = promisify(execFile);
const CLI = resolve('bin/ronin-act');
const REPO = 'northwind/shoppingcart';
const PR = `${REPO}#51`;
const ENTRY = { productRepo: REPO } as RepoEntry;

const h = vi.hoisted(() => ({
  exec: vi.fn(async (..._: unknown[]) => ({ exitCode: 0, output: 'UPDATE 1' })),
  logs: vi.fn(async (..._: unknown[]) => ({ log: 'api | listo' })),
}));

vi.mock('@platform/agents/repo-context.js', () => ({ withActiveRepo: (_: unknown, fn: () => unknown) => fn() }));
vi.mock('@domains/previews/preview/exec.js', () => ({ execInPreview: h.exec }));
vi.mock('@domains/previews/preview/logs.js', () => ({ logsOfPreview: h.logs }));

const { execOnItem, logsOnItem } = await import('../actions/preview.js');

const SQL = "update feature_flags set enabled = true where name = 'cupones';";
const COMMAND = ['app.exec', '--service', 'db', '--command', 'psql -v ON_ERROR_STOP=1', '--stdin', SQL];

describe.skipIf(!TEST_DATABASE_URL)("app.exec on the item's preview", () => {
  let db: Db;
  let drop: () => Promise<void>;
  let acting: ChatActions | null = null;
  let n = 100;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    await db.deleteFrom('chat_gaps').execute();
  });

  afterEach(async () => {
    await acting?.server.close();
    acting = null;
  });

  afterAll(async () => {
    await drop();
  });

  // A turn of a chat whose person the page offered it on `offered`, or not.
  async function turn(offered: string | null, inItem = true): Promise<void> {
    const conversation = await openConversation(db, REPO, { item: `${REPO}#${++n}`, kind: 'issue', related: [] });
    const message = await addMessage(db, conversation, { kind: 'person', author: 'persona', text: 'Prende los cupones', status: 'taken' });
    acting = await startChatActions({
      conversation: conversation.id,
      repo: REPO,
      label: 'chat',
      db,
      fromRun: () => true,
      ...(inItem ? { execInPreview: (asked) => execOnItem(ENTRY, asked), logsOfPreview: (asked) => logsOnItem(ENTRY, asked) } : {}),
    });
    acting.server.bind(process.pid);
    acting.asking({ messageN: message.n, by: 'persona', offered: offered ? ['app.exec', 'preview.logs'].map((action) => ({ action, item: offered })) : [] });
  }

  async function act(args: string[]): Promise<{ ok: boolean; out: string }> {
    const { url, token } = acting!.server;

    return execFileAsync(CLI, args, { env: { PATH: process.env.PATH, RONIN_ACTIONS_URL: url, RONIN_ACTIONS_TOKEN: token } }).then(
      ({ stdout }) => ({ ok: true, out: stdout }),
      (error: { stderr: string }) => ({ ok: false, out: error.stderr }),
    );
  }

  const gaps = () => db.selectFrom('chat_gaps').select('action').execute();

  it('runs at once on the preview of the PR offered, for who wrote, and leaves no card', async () => {
    // Arrange
    await turn(PR);

    // Act
    const done = await act(COMMAND);

    // Assert
    expect(done).toEqual({ ok: true, out: '{"ok":true,"exitCode":0}\nUPDATE 1\n' });
    expect(h.exec.mock.calls).toEqual([[51, 'persona', { service: 'db', command: 'psql -v ON_ERROR_STOP=1', oneOff: false, stdin: SQL }]]);
    expect(await db.selectFrom('chat_actions').select('id').execute()).toEqual([]);
  });

  it('reads what that preview printed, for who wrote (#1146)', async () => {
    // Arrange
    await turn(PR);

    // Act
    const read = await act(['preview.logs', '--service', 'api']);

    // Assert
    expect(read.ok).toBe(true);
    expect(read.out).toContain('api | listo');
    expect(h.logs.mock.calls).toEqual([[51, 'persona', { service: 'api' }]]);
    expect(await db.selectFrom('chat_actions').select('id').execute()).toEqual([]);
  });

  it('has no logs to read without the preview up, and that is not kept as something ronin cannot do', async () => {
    // Arrange
    await turn(null);

    // Act
    const refused = await act(['preview.logs']);

    // Assert
    expect(refused.ok).toBe(false);
    expect(h.logs).not.toHaveBeenCalled();
    expect(await gaps()).toEqual([]);
  });

  it('is not there without the preview up, and that is not kept as something ronin cannot do', async () => {
    // Arrange
    await turn(null);

    // Act
    const refused = await act(COMMAND);

    // Assert
    expect(refused.ok).toBe(false);
    expect(refused.out).toContain('no tiene "app.exec"');
    expect(h.exec).not.toHaveBeenCalled();
    expect(await gaps()).toEqual([]);
  });

  it("is never there out of an item's chat, nor between turns", async () => {
    // Arrange
    await turn(PR, false);

    // Act
    const elsewhere = await act(COMMAND);
    await acting!.server.close();
    await turn(PR);
    acting!.asking(null);
    const between = await act(COMMAND);

    // Assert
    expect([elsewhere.ok, between.ok]).toEqual([false, false]);
    expect(h.exec).not.toHaveBeenCalled();
    expect(await gaps()).toEqual([{ action: 'app.exec' }]);
  });

  it('tells the agent why the preview refused it', async () => {
    // Arrange
    h.exec.mockRejectedValueOnce(new ActionRefused('la preview no está arriba: primero se levanta con preview.up'));
    await turn(PR);

    // Act
    const refused = await act(COMMAND);

    // Assert
    expect(refused).toMatchObject({ ok: false, out: expect.stringContaining('la preview no está arriba: primero se levanta con preview.up') });
  });

  it('is refused on a preview of another repository', async () => {
    // Arrange
    await turn('contoso/contoso#51');

    // Act
    const refused = await act(COMMAND);

    // Assert
    expect(refused).toMatchObject({ ok: false, out: expect.stringContaining('no es de este repositorio') });
    expect(h.exec).not.toHaveBeenCalled();
  });
});
