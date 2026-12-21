import { specCommitChanges, specHistory, specRepoDir } from '@platform/git/spec-repo.js';
import { folderInRepo, localBranchOf } from './local.js';
import type { SpecSession } from './store.js';

// The versions of a spec of the specs git (#1141): each answer that changed
// it is a commit, and Archivos shows any of them with its diff. A spec in
// the repo's pull request (before #1141) has none here.

export interface SpecVersion {
  sha: string;
  subject: string;
  author: string;
  at: string;
  files: number;
}

export interface SpecVersionFile {
  path: string;
  status: 'added' | 'modified' | 'removed' | 'renamed';
  additions: number;
  deletions: number;
  patch: string;
}

// Its versions, the newest first: on its branch while it's talked over, on
// `main` once approved. One stopped has no branch left: none.
export async function specVersions(session: SpecSession): Promise<SpecVersion[]> {
  const ref = refOf(session);
  if (!ref) return [];

  const history = await specHistory(specRepoDir(session.specRepo!), ref, folderInRepo(session.specDir));

  return history.map((c) => ({ sha: c.sha, subject: c.subject, author: c.author, at: c.at, files: c.files.length }));
}

// What one of its versions changed, by each file's path in its folder; null
// when the commit isn't one of its versions.
export async function specVersionFiles(session: SpecSession, sha: string): Promise<SpecVersionFile[] | null> {
  if (!(await specVersions(session)).some((v) => v.sha === sha)) return null;

  const folder = folderInRepo(session.specDir);
  const changes = await specCommitChanges(specRepoDir(session.specRepo!), sha, folder);

  return changes.map((c) => ({
    path: c.path.slice(folder.length + 1),
    status: c.status,
    additions: count(c.patch, '+'),
    deletions: count(c.patch, '-'),
    patch: c.patch,
  }));
}

function refOf(session: SpecSession): string | null {
  if (!session.specRepo) return null;
  if (session.approvedAt) return 'main';

  return session.status === 'closed' ? null : localBranchOf(session.id);
}

// A patch's lines that add or take out, without its file headers.
const count = (patch: string, sign: '+' | '-') => patch.split('\n').filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3))).length;
