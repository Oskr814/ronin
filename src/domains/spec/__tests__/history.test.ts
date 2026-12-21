import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { config } from '@platform/config/config.js';
import { commitSpecCheckout, ensureSpecRepo, specCheckout, startSpecBranch, takeSpecHead } from '@platform/git/spec-repo.js';
import { specVersionFiles, specVersions } from '../history.js';
import { folderInRepo, localBranchOf } from '../local.js';
import type { SpecSession } from '../store.js';

const SPEC_DIR = '.ronin-spec/shoppingcart/2026-12-21-descuentos';

describe("a spec's versions in the specs git (#1141)", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'spec-history-'));
    (config as { specsDir: string }).specsDir = join(root, 'specs');
  });

  // A spec talked over: each answer, a commit on its branch.
  async function talked(answers: Array<Record<string, string>>): Promise<SpecSession> {
    const session = { id: 'sp1', specRepo: '7', specDir: SPEC_DIR, status: 'idle', approvedAt: null } as unknown as SpecSession;
    const repo = await ensureSpecRepo('7');
    let head = await startSpecBranch(repo, localBranchOf(session.id));
    for (const [i, files] of answers.entries()) {
      const c = await specCheckout(repo, localBranchOf(session.id), join(root, `c${i}`), null);
      for (const [path, text] of Object.entries(files)) {
        const file = join(c.dir, folderInRepo(SPEC_DIR), path);
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, text);
      }
      await commitSpecCheckout(c, folderInRepo(SPEC_DIR), `Respuesta ${i + 1}`);
      head = await takeSpecHead(repo, localBranchOf(session.id), c, head);
    }

    return session;
  }

  it('lists each answer that changed it, the newest first, and what one changed by its path in the folder', async () => {
    // Arrange
    const session = await talked([{ 'spec.md': '# Descuentos\n' }, { 'spec.md': '# Descuentos\n\nPor volumen.\n', 'design.md': '# Cómo\n' }]);

    // Act
    const versions = await specVersions(session);
    const last = await specVersionFiles(session, versions[0]!.sha);

    // Assert
    expect(versions.map((v) => [v.subject, v.files])).toEqual([
      ['Respuesta 2', 2],
      ['Respuesta 1', 1],
    ]);
    expect(last?.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ['design.md', 'added', 1, 0],
      ['spec.md', 'modified', 2, 0],
    ]);
  });

  it("doesn't read a commit that isn't one of its versions, and a stopped one has none", async () => {
    // Arrange
    const session = await talked([{ 'spec.md': '# Descuentos\n' }]);

    // Act
    const other = await specVersionFiles(session, 'f'.repeat(40));
    const stopped = await specVersions({ ...session, status: 'closed' });

    // Assert
    expect(other).toBeNull();
    expect(stopped).toEqual([]);
  });
});
