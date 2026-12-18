import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { dropAttachments, keepAttachments } from '../attachments.js';
import { readyCheckout } from '../checkout.js';
import { sweepChatDirs, sweepChatFiles } from '../cleanup.js';
import { cloneDirFor, conversationOfClone, conversationOfHome, filesDirFor, homeDirFor } from '../paths.js';
import { addMessage, ensureSession, listMessages, updateSession } from '../store.js';
import { newConversation, REPO } from './helpers.js';

// What the chat has on disk: the clone it reads, the attachments, and what
// the tick takes of them, on a real repository and a real database.

const ANA = 'ana-dev';
const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!TEST_DATABASE_URL)('what the chat keeps on disk', () => {
  const db = useTestDb(['conversations', 'locks', 'lock_waits']);
  const root = mkdtempSync(join(tmpdir(), 'ronin-chat-'));
  const origin = join(root, 'origin');
  const entry = { productRepo: REPO, productRepoPath: join(root, 'repo'), worktreeBasePath: join(root, 'worktrees'), worktreeBaseRef: 'origin/main' };
  const mutable = config as { chatAttachmentsDir: string };
  const filesBefore = config.chatAttachmentsDir;
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
  const inRepo = <T>(fn: () => Promise<T>) => withActiveRepo(entry as never, fn);
  const commit = (text: string) => {
    writeFileSync(join(origin, 'a.txt'), text);
    git(origin, 'add', '-A');
    git(origin, 'commit', '--quiet', '-m', text);
  };

  beforeAll(() => {
    mutable.chatAttachmentsDir = join(root, 'adjuntos');
    mkdirSync(origin);
    git(origin, 'init', '--quiet', '-b', 'main');
    commit('base');
    execFileSync('git', ['clone', '--quiet', origin, entry.productRepoPath]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(() => {
    mutable.chatAttachmentsDir = filesBefore;
    rmSync(root, { recursive: true, force: true });
  });

  it('reads the base in a clone of its own, which follows it, and goes a day after its last use', async () => {
    // Arrange
    const conversation = await newConversation(db());
    await ensureSession(db(), conversation.id, ANA);
    const read = (dir: string) => readFileSync(join(dir, 'a.txt'), 'utf8');

    // Act
    const checkout = await inRepo(() => readyCheckout(conversation, null));
    const first = read(checkout.dir);
    commit('nuevo');
    const soon = await inRepo(() => checkout.refresh());
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    const later = await inRepo(() => checkout.refresh());
    vi.restoreAllMocks();
    const second = read(checkout.dir);
    const again = await inRepo(() => readyCheckout(conversation, null));
    await updateSession(db(), conversation, ANA, { status: 'open', pid: process.pid });
    await inRepo(() => sweepChatDirs(db(), Date.now() + 2 * DAY));
    const inUse = existsSync(checkout.dir);
    await updateSession(db(), conversation, ANA, { status: 'idle', pid: null });
    await inRepo(() => sweepChatDirs(db(), Date.now() + DAY / 2));
    const recent = existsSync(checkout.dir);
    await inRepo(() => sweepChatDirs(db(), Date.now() + 2 * DAY));

    // Assert
    expect([first, second]).toEqual(['base', 'nuevo']);
    expect([soon, later]).toEqual([false, true]);
    expect(again.dir).toBe(checkout.dir);
    expect([inUse, recent, existsSync(checkout.dir)]).toEqual([true, true, false]);
  });

  it("keeps each person's home apart, without their name, until ninety days unused", async () => {
    // Arrange
    const conversation = await newConversation(db());
    const [clone, home, other] = await inRepo(async () => [
      cloneDirFor(conversation.id),
      homeDirFor(conversation.id, ANA),
      homeDirFor(conversation.id, 'luis-qa'),
    ]);
    mkdirSync(home, { recursive: true });

    // Act
    await inRepo(() => sweepChatDirs(db(), Date.now() + 89 * DAY));
    const before = existsSync(home);
    await inRepo(() => sweepChatDirs(db(), Date.now() + 91 * DAY));

    // Assert
    expect(home).not.toBe(other);
    expect(home).not.toContain(ANA);
    const name = (dir: string) => dir.split('/').at(-1)!;
    expect([conversationOfClone(name(clone)), conversationOfHome(name(home)), conversationOfClone(name(home))]).toEqual([
      conversation.id,
      conversation.id,
      null,
    ]);
    expect([before, existsSync(home)]).toEqual([true, false]);
  });

  it('deletes the attachments ninety days after the last use, and their message keeps the names', async () => {
    // Arrange
    const conversation = await newConversation(db());
    const upload = { name: 'Notas del carrito.md', size: 4, bytes: async () => new TextEncoder().encode('hola').buffer as ArrayBuffer };
    const attachments = await keepAttachments(conversation.id, [upload, upload]);
    await addMessage(db(), conversation, { kind: 'person', author: ANA, text: 'Mira', status: 'done', attachments });
    const dir = filesDirFor(conversation.id);
    const orphan = filesDirFor('00000000-0000-4000-8000-000000000000');
    mkdirSync(orphan, { recursive: true });

    // Act
    const early = await sweepChatFiles(db(), Date.now() + 89 * DAY);
    const kept = readdirSync(dir).length;
    const late = await sweepChatFiles(db(), Date.now() + 91 * DAY);

    // Assert
    expect([early, kept, late]).toEqual([1, 2, 1]);
    expect([existsSync(orphan), existsSync(dir)]).toEqual([false, false]);
    expect((await listMessages(db(), conversation.id, ANA)).messages[0]!.attachments).toEqual([
      { name: 'Notas-del-carrito.md', type: 'text/markdown', size: 4, path: '' },
      { name: 'Notas-del-carrito.md', type: 'text/markdown', size: 4, path: '' },
    ]);
  });

  it('keeps a file that was just attached to an old conversation, and drops one whose message was already there', async () => {
    // Arrange
    const conversation = await newConversation(db());
    const old = new Date(Date.now() - 100 * DAY);
    await db().updateTable('conversations').set({ active_at: old.toISOString() }).where('id', '=', conversation.id).execute();
    const [file] = await keepAttachments(conversation.id, [{ name: 'a.txt', size: 1, bytes: async () => new ArrayBuffer(1) }]);

    // Act
    const justNow = await sweepChatFiles(db());
    const there = existsSync(file!.path);
    await dropAttachments([file!]);
    const dropped = !existsSync(file!.path);
    utimesSync(filesDirFor(conversation.id), old, old);
    const unused = await sweepChatFiles(db());

    // Assert
    expect([justNow, there, dropped, unused]).toEqual([0, true, true, 1]);
  });
});
