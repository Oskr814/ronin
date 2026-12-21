import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { config } from '@platform/config/config.js';
import { specFilesAt, specRepoDir } from '@platform/git/spec-repo.js';

// Its draft pull request, as the code integration would answer.
const pr = vi.hoisted(() => ({ state: 'OPEN', said: [] as string[], closed: [] as number[] }));
vi.mock('@domains/model/repo-code.js', () => ({
  readPrHead: async () => ({ state: pr.state }),
  commentOnPr: async (_n: number, body: string) => pr.said.push(body),
  closePr: async (n: number) => pr.closed.push(n),
}));
vi.mock('../milestones.js', () => ({ workTargetOf: async () => null }));

const { withActiveRepo } = await import('@platform/agents/repo-context.js');
const { migrateLegacySpecs, MIGRATED_NOTE } = await import('../migrate.js');
const { folderInRepo, localBranchOf } = await import('../local.js');
const { createSession, getSession, updateSession } = await import('../store.js');
const { newSession } = await import('./conversation-helpers.js');

const OLD = 'docs/ronin/specs/2026-12-19-telefono';
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

describe.skipIf(!TEST_DATABASE_URL)('the specs under way, to the specs git (#1141)', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let root: string;
  let product: string;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'spec-migrate-'));
    (config as { specsDir: string }).specsDir = join(root, 'specs');
    Object.assign(pr, { state: 'OPEN', said: [], closed: [] });
    // The product repo, a clone of its origin.
    const origin = join(root, 'origin.git');
    git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
    product = join(root, 'product');
    git(root, 'clone', '--quiet', origin, product);
    git(product, 'config', 'user.email', 'ronin@example.com');
    git(product, 'config', 'user.name', 'ronin');
    git(product, 'commit', '--quiet', '--allow-empty', '-m', 'base');
    git(product, 'push', '--quiet', 'origin', 'main');
  });

  const entry = () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: product, worktreeBasePath: join(root, 'ronin-worktrees') }) as never;

  it('takes the draft from its checkout, closes its draft pull request with a note, and leaves the conversation going on', async () => {
    // Arrange
    const s = await createSession(db, newSession({ specDir: OLD }));
    const files = [{ path: `${OLD}/spec.md`, status: 'added', additions: 1, deletions: 0, patch: '', changedIn: 2 }] as never;
    await updateSession(db, s.id, { status: 'idle', prNumber: 212, prState: 'open', checkout: 'x', agentSession: 'agent-1', files });
    const draft = join(process.env.WORKTREE_BASE_PATH!, `spec-session-${s.id}`, OLD);
    mkdirSync(join(draft, 'assets'), { recursive: true });
    writeFileSync(join(draft, 'spec.md'), '# Teléfono\n');
    writeFileSync(join(draft, 'assets', 'prototipo-1.html'), '<p>1</p>');

    // Act
    const done = await withActiveRepo(entry(), () => migrateLegacySpecs(db));

    // Assert
    const now = (await getSession(db, s.id))!;
    expect(done).toEqual([{ session: s.id, issue: s.issueKey, files: 2, closedPr: 212 }]);
    expect(now).toMatchObject({ status: 'idle', specRepo: 'sin-workspace', prNumber: null, prState: null, checkout: null, agentSession: null });
    expect(now.specDir).toBe('.ronin-spec/shoppingcart/2026-12-19-telefono');
    expect(now.files[0]!.path).toBe('.ronin-spec/shoppingcart/2026-12-19-telefono/spec.md');
    const kept = await specFilesAt(specRepoDir('sin-workspace'), localBranchOf(s.id), folderInRepo(now.specDir));
    expect(kept.map((f) => f.path).sort()).toEqual(['shoppingcart/2026-12-19-telefono/assets/prototipo-1.html', 'shoppingcart/2026-12-19-telefono/spec.md']);
    expect(pr).toMatchObject({ said: [MIGRATED_NOTE], closed: [212] });
    await updateSession(db, s.id, { status: 'closed' });
  });

  it('takes it from its pushed branch without a checkout, and deletes the branch on origin', async () => {
    // Arrange
    const s = await createSession(db, newSession({ specDir: OLD }));
    await updateSession(db, s.id, { status: 'idle' });
    git(product, 'checkout', '--quiet', '-b', s.branch);
    mkdirSync(join(product, OLD), { recursive: true });
    writeFileSync(join(product, OLD, 'spec.md'), '# Teléfono\n');
    git(product, 'add', '-A');
    git(product, 'commit', '--quiet', '-m', 'Borrador');
    git(product, 'push', '--quiet', 'origin', s.branch);
    git(product, 'checkout', '--quiet', 'main');

    // Act
    const done = await withActiveRepo(entry(), () => migrateLegacySpecs(db));

    // Assert
    expect(done).toEqual([{ session: s.id, issue: s.issueKey, files: 1, closedPr: null }]);
    expect(git(product, 'ls-remote', '--heads', 'origin', s.branch)).toBe('');
    expect(git(product, 'branch', '--list', s.branch)).toBe('');
    await updateSession(db, s.id, { status: 'closed' });
  });
});
