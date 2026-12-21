import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { config } from '@platform/config/config.js';
import { commitSpecCheckout, ensureSpecRepo, specCheckout, startSpecBranch, takeSpecHead } from '@platform/git/spec-repo.js';
import { ApproveRefused, approvedFiles, approvedSpecOf, approvedWaiting, approveLocalSpec, setPlanState } from '../approve.js';
import { folderInRepo, freeSpecDir, localBranchOf } from '../local.js';
import { addMessage, createSession, getSession, updateSession, type SpecSession } from '../store.js';
import { newSession } from './conversation-helpers.js';

// Its process isn't running: approving one launches a job to take its things down.
const launched = vi.hoisted(() => [] as unknown[]);
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (...args: unknown[]) => launched.push(args) }));

const SPEC_DIR = '.ronin-spec/shoppingcart/2026-12-21-descuentos';

describe.skipIf(!TEST_DATABASE_URL)('approving a spec of the specs git (#1141)', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let root: string;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'spec-approve-'));
    (config as { specsDir: string }).specsDir = join(root, 'specs');
    launched.length = 0;
  });

  // A session whose answers wrote its spec, committed as its conversation does.
  async function drafted(files: Record<string, string>): Promise<SpecSession> {
    const session = await createSession(db, newSession({ specRepo: '7', specDir: await freeSpecDir(db, '7', SPEC_DIR) }));
    const repo = await ensureSpecRepo('7');
    const base = await startSpecBranch(repo, localBranchOf(session.id));
    const c = await specCheckout(repo, localBranchOf(session.id), join(root, session.id), null);
    for (const [path, text] of Object.entries(files)) {
      const file = join(c.dir, folderInRepo(session.specDir), path);
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, text);
    }
    await commitSpecCheckout(c, folderInRepo(session.specDir), 'Borrador');
    const head = await takeSpecHead(repo, localBranchOf(session.id), c, base);
    await updateSession(db, session.id, { status: 'idle', headSha: head, baseSha: base });

    return (await getSession(db, session.id))!;
  }

  it('merges its branch into main, ends its conversation and leaves its work to start', async () => {
    // Arrange
    const session = await drafted({ 'spec.md': '# Descuentos por volumen\n', 'design.md': '# Cómo\n', 'assets/prototipo-1.html': '<p>1</p>' });

    // Act
    await approveLocalSpec(db, session, 'ana-dev');

    // Assert
    const now = (await getSession(db, session.id))!;
    expect(now).toMatchObject({ status: 'closed', outcome: 'merged', approvedBy: 'ana-dev', planState: 'waiting' });
    const repo = join(root, 'specs', '7');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    expect(git('log', '-1', '--format=%s', 'main')).toBe('Aprobado: Descuentos por volumen (ana-dev)');
    expect(git('branch', '--list', localBranchOf(session.id))).toBe('');
    expect(await approvedFiles(now)).toEqual([
      { path: 'design.md', content: '# Cómo\n' },
      { path: 'spec.md', content: '# Descuentos por volumen\n' },
    ]);
    expect((await approvedWaiting(db, session.repo)).map((s) => s.id)).toContain(session.id);
    expect((await approvedSpecOf(db, session.repo, session.issue))?.id).toBe(session.id);
    expect(launched).toHaveLength(1);
  });

  it('gives a new spec the next free folder when another one of the workspace has it', async () => {
    // Arrange
    const first = await drafted({ 'spec.md': '# Descuentos\n' });

    // Act
    const second = await freeSpecDir(db, '7', first.specDir);
    const elsewhere = await freeSpecDir(db, '8', first.specDir);

    // Assert
    expect(second).toBe(`${first.specDir}-2`);
    expect(elsewhere).toBe(first.specDir);
  });

  it('is approved once', async () => {
    // Arrange
    const session = await drafted({ 'spec.md': '# Descuentos\n' });
    await approveLocalSpec(db, session, 'ana-dev');

    // Act
    const again = approveLocalSpec(db, (await getSession(db, session.id))!, 'luis-qa');

    // Assert
    await expect(again).rejects.toThrow(new ApproveRefused('este spec ya se aprobó'));
  });

  it('is not approved before ronin wrote it, nor while ronin answers', async () => {
    // Arrange
    const empty = await createSession(db, newSession({ specRepo: '7', specDir: SPEC_DIR }));
    const answering = await drafted({ 'spec.md': '# Descuentos\n' });
    await addMessage(db, answering, { author: 'ana-dev', text: 'Una cosa más', status: 'queued' });

    // Act
    const before = approveLocalSpec(db, empty, 'ana-dev');
    const during = approveLocalSpec(db, answering, 'ana-dev');

    // Assert
    await expect(before).rejects.toThrow('ronin todavía no escribió el spec');
    await expect(during).rejects.toThrow('ronin está respondiendo');
    expect((await getSession(db, answering.id))?.status).toBe('idle');
  });

  it('leaves the started and the blocked out of the ones waiting to start', async () => {
    // Arrange
    const started = await drafted({ 'spec.md': '# Uno\n' });
    const blocked = await drafted({ 'spec.md': '# Dos\n' });
    await approveLocalSpec(db, started, 'ana-dev');
    await approveLocalSpec(db, blocked, 'ana-dev');

    // Act
    await setPlanState(db, started.id, 'started');
    await setPlanState(db, blocked.id, 'blocked');

    // Assert
    const waiting = (await approvedWaiting(db, started.repo)).map((s) => s.id);
    expect(waiting).not.toContain(started.id);
    expect(waiting).not.toContain(blocked.id);
  });
});
