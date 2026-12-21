import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import type { Db } from '@platform/db/db.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { releaseCheckout } from '@platform/agents/agent-user.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { sameProcess } from '@platform/workers/process.js';
import { commitSpecCheckout, ensureSpecRepo, specCheckout, startSpecBranch, takeSpecHead } from '@platform/git/spec-repo.js';
import { closePr, commentOnPr, readPrHead } from '@domains/model/repo-code.js';
import { modelWrites } from '../model/writes.js';
import { folderInRepo, freeSpecDir, localBranchOf, SPEC_MOUNT, specRepoOf } from './local.js';
import { workTargetOf } from './milestones.js';
import { checkoutDirFor } from './paths.js';
import { openSessions, type SpecSession } from './store.js';

// The specs under way when #1141 is deployed, from the product repo to the
// workspace's specs git, once (`node dist/apps/cli/specs.js migrate`, on the
// runner): their draft, as their checkout has it (or their pushed branch,
// without one), goes to their branch in the specs git in one commit; their
// draft pull request, if they had one, is closed with a comment that says
// where the spec goes on; their branch in the product repo is deleted. The
// conversation goes on as it was, in a new checkout at the repo's base. An
// approved one isn't here: its parts read it where it is.

export const MIGRATED_NOTE =
  'El spec sigue en ronin: se conversa y se aprueba en el chat del issue, en el tablero, y sus archivos quedan en ronin, con su historial. Este pull request ya no se usa.';

export type Migrated = { session: string; issue: string; files: number; closedPr: number | null } | { session: string; issue: string; skipped: string };

// The active repo's, one by one: one that can't be moved now (its answer
// under way) is left as it is, to run it again later.
export async function migrateLegacySpecs(db: Db): Promise<Migrated[]> {
  const repo = activeRepo().productRepo;
  const done: Migrated[] = [];
  for (const s of await openSessions(db, repo)) {
    if (s.specRepo) continue;
    if (s.status === 'starting' || (s.status === 'open' && sameProcess(s.pid, s.pidMark))) {
      done.push({ session: s.id, issue: s.issueKey, skipped: 'está respondiendo: vuelve a correrlo cuando termine' });
      continue;
    }

    done.push(await migrateLegacySpec(db, s));
  }

  return done;
}

// One, also from its own process when it comes back before the script ran (daemon.ts).
export async function migrateLegacySpec(db: Db, s: SpecSession): Promise<Migrated> {
  const files = await draftOf(s);
  const specRepo = await specRepoOf(db, s.repo);
  const specDir = await freeSpecDir(db, specRepo, `${SPEC_MOUNT}/${s.repo.split('/').pop()}/${basename(s.specDir)}`);
  const repo = await ensureSpecRepo(specRepo);
  const branch = localBranchOf(s.id);
  const base = await startSpecBranch(repo, branch);
  const scratch = await mkdtemp(join(tmpdir(), 'spec-migrate-'));
  let head = base;
  try {
    const c = await specCheckout(repo, branch, join(scratch, 'spec'), null);
    for (const [path, text] of files) {
      const file = join(c.dir, folderInRepo(specDir), path);
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, text);
    }
    // Without a draft yet, its branch starts empty, as a new spec's.
    if (files.length && (await commitSpecCheckout(c, folderInRepo(specDir), `Borrador traído de ${s.branch}`)))
      head = await takeSpecHead(repo, branch, c, base);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }

  const closedPr = await closeDraftPr(db, s);
  await dropProductBranch(s);
  await db
    .updateTable('spec_sessions')
    .set({
      spec_repo: specRepo,
      spec_dir: specDir,
      base_sha: base,
      head_sha: head === base ? null : head,
      checkout: null,
      // Its agent's session knew the old folder: the next answer starts with the new one.
      agent_session: null,
      pr_number: null,
      pr_state: null,
      pr_requested_by: null,
      files: JSON.stringify(s.files.map((f) => ({ ...f, path: f.path.replace(s.specDir, specDir) }))),
    })
    .where('id', '=', s.id)
    .execute();
  log.info(`spec ${s.issueKey}: migrado al git de specs, en ${specDir}`);

  return { session: s.id, issue: s.issueKey, files: files.length, closedPr };
}

// Its draft: its checkout's folder, also what wasn't committed; without a
// checkout, its branch as it was pushed; without either, nothing yet.
async function draftOf(s: SpecSession): Promise<Array<[string, Buffer]>> {
  const folder = join(checkoutDirFor(s.id), s.specDir);
  if (await host().fs.exists(folder)) return walk(folder, folder);

  const repo = activeRepo().productRepoPath;
  const ref = `refs/remotes/origin/${s.branch}`;
  const git = (...args: string[]) => host().exec('git', args, { cwd: repo });
  await git('fetch', '--quiet', 'origin').catch(() => {});
  const listed = await git('ls-tree', '-r', '--name-only', ref, '--', `${s.specDir}/`).catch(() => ({ stdout: '' }));
  const paths = listed.stdout.split('\n').filter(Boolean);

  return Promise.all(paths.map(async (p) => [p.slice(s.specDir.length + 1), Buffer.from((await git('show', `${ref}:${p}`)).stdout)] as [string, Buffer]));
}

async function walk(root: string, dir: string): Promise<Array<[string, Buffer]>> {
  const found: Array<[string, Buffer]> = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await walk(root, path)));
    else if (entry.isFile()) found.push([relative(root, path), await readFile(path)]);
  }

  return found;
}

// Its draft pull request, closed with a comment that says where it goes on;
// its change ended in the model, so the work's page doesn't keep it.
async function closeDraftPr(db: Db, s: SpecSession): Promise<number | null> {
  if (s.prNumber === null) return null;

  const { state } = await readPrHead(s.prNumber);
  if (state !== 'OPEN') return null;

  await commentOnPr(s.prNumber, MIGRATED_NOTE);
  await closePr(s.prNumber);
  const target = await workTargetOf(db, s);
  if (target !== null) await modelWrites('spec').workChangeEnded(target, s.prNumber, false);

  return s.prNumber;
}

// Its checkout (the conversation makes a new one at the base) and its
// branch, here and on origin. Its attachments and its agent's home stay.
async function dropProductBranch(s: SpecSession): Promise<void> {
  const repo = activeRepo().productRepoPath;
  const dir = checkoutDirFor(s.id);
  await releaseCheckout(dir);
  await rm(dir, { recursive: true, force: true });
  const git = (...args: string[]) =>
    host()
      .exec('git', args, { cwd: repo })
      .catch(() => null);
  await git('worktree', 'prune');
  await git('branch', '-D', s.branch);
  if (await git('rev-parse', '--verify', '--quiet', `refs/remotes/origin/${s.branch}`)) await git('push', '--quiet', 'origin', '--delete', s.branch);
}
