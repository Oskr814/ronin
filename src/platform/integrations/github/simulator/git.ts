import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

// The simulated GitHub's code (#1018): one bare repo per repository, under
// the root, at <owner>/<repo>.git, as git-http-backend serves it. Commits
// are written with plumbing (no worktree), so the simulator can seed and
// push code on its own; people push over HTTP (git-http.ts).

// git's empty tree: what a first commit is compared against.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

// Between the fields of a commit in the log's format.
const SEP = '\x1f';
const FORMAT = ['%H', '%P', '%an', '%ae', '%aI', '%cn', '%ce', '%cI', '%T', '%B'].join(SEP);

export interface SimGitFile {
  path: string;
  previousPath?: string;
  status: 'added' | 'removed' | 'modified' | 'renamed';
  additions: number;
  deletions: number;
  // The hunks, as GitHub's patch; null for a binary file.
  patch: string | null;
}

export interface SimGitPerson {
  name: string;
  email: string;
  date: string;
}

export interface SimGitCommit {
  sha: string;
  parents: string[];
  tree: string;
  author: SimGitPerson;
  committer: SimGitPerson;
  message: string;
}

export interface SimGitTreeEntry {
  type: 'file' | 'dir';
  name: string;
  path: string;
  sha: string;
  size: number;
}

export type SimGitEntry = { type: 'file'; path: string; sha: string; content: Buffer } | { type: 'dir'; path: string; entries: SimGitTreeEntry[] };

const STATUS: Record<string, SimGitFile['status']> = { A: 'added', D: 'removed', M: 'modified', T: 'modified', R: 'renamed' };

const IDENTITY = {
  GIT_AUTHOR_NAME: 'GitHub simulado',
  GIT_AUTHOR_EMAIL: 'simulador@example.com',
  GIT_COMMITTER_NAME: 'GitHub simulado',
  GIT_COMMITTER_EMAIL: 'simulador@example.com',
};

export class SimGit {
  private nextIndex = 0;
  // Absolute: git runs with cwd and GIT_DIR both at the repo.
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  dirOf(fullName: string): string {
    const dir = join(this.root, `${fullName}.git`);
    if (!dir.startsWith(this.root + sep)) throw new Error(`simulador: ${fullName} queda fuera de gitRoot`);

    return dir;
  }

  // A new bare repo with one commit of the files on the branch, its HEAD.
  init(fullName: string, defaultBranch: string, files: Record<string, string>): string {
    const dir = this.dirOf(fullName);

    mkdirSync(dir, { recursive: true });
    this.run(dir, ['init', '--quiet', '--bare', `--initial-branch=${defaultBranch}`]);
    this.run(dir, ['config', 'http.receivepack', 'true']);

    return this.commit(fullName, defaultBranch, files, 'Primer commit');
  }

  // A commit on the branch with the files changed (null: removed); a branch
  // that doesn't exist starts from HEAD. Returns the new sha.
  commit(fullName: string, branch: string, files: Record<string, string | null>, message: string): string {
    const dir = this.dirOf(fullName);
    const ref = `refs/heads/${branch}`;
    const current = this.resolve(dir, ref);
    const parent = current ?? this.resolve(dir, 'HEAD');
    const index = join(dir, `sim-index-${process.pid}-${(this.nextIndex += 1)}`);
    const env = { GIT_INDEX_FILE: index };

    try {
      if (parent) this.run(dir, ['read-tree', parent], env);
      else this.run(dir, ['read-tree', '--empty'], env);

      for (const [path, text] of Object.entries(files)) {
        if (text === null) {
          // --force-remove wants a worktree; a zero mode removes it from the index without one.
          this.run(dir, ['update-index', '--index-info'], env, `0 ${'0'.repeat(40)}\t${path}\n`);
          continue;
        }

        const blob = this.run(dir, ['hash-object', '-w', '--stdin'], env, text);
        this.run(dir, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], env);
      }

      const tree = this.run(dir, ['write-tree'], env);
      const sha = this.run(dir, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message]);
      this.run(dir, ['update-ref', ref, sha, current ?? '']);

      return sha;
    } finally {
      rmSync(index, { force: true });
    }
  }

  // Each branch with its head.
  refs(fullName: string): Map<string, string> {
    const out = this.run(this.dirOf(fullName), ['for-each-ref', '--format=%(refname:strip=2) %(objectname)', 'refs/heads']);
    const refs = new Map<string, string>();

    for (const line of out.split('\n')) {
      const [branch, sha] = line.split(' ');
      if (branch && sha) refs.set(branch, sha);
    }

    return refs;
  }

  // Whether a is b or comes before it.
  isAncestor(fullName: string, a: string, b: string): boolean {
    try {
      this.run(this.dirOf(fullName), ['merge-base', '--is-ancestor', a, b]);

      return true;
    } catch {
      return false;
    }
  }

  // The commit a ref or sha names; null when there's none.
  commitSha(fullName: string, ref: string): string | null {
    if (ref.startsWith('-')) return null;

    return this.resolve(this.dirOf(fullName), ref);
  }

  // Where the two meet; null when they don't.
  mergeBase(fullName: string, a: string, b: string): string | null {
    try {
      return this.run(this.dirOf(fullName), ['merge-base', a, b]) || null;
    } catch {
      return null;
    }
  }

  // The commit, with its parents and message; null when there's none.
  commitOf(fullName: string, ref: string): SimGitCommit | null {
    const sha = this.commitSha(fullName, ref);
    if (!sha) return null;

    return this.parseLog(this.exec(this.dirOf(fullName), ['log', '-1', '-z', `--format=${FORMAT}`, sha]))[0] ?? null;
  }

  // The commits after `from` up to `to`, oldest first.
  log(fullName: string, from: string, to: string): SimGitCommit[] {
    return this.parseLog(this.exec(this.dirOf(fullName), ['log', '--reverse', '-z', `--format=${FORMAT}`, `${from}..${to}`]));
  }

  // What changed from one commit to another (from null: from nothing),
  // file by file, with renames found.
  diff(fullName: string, from: string | null, to: string): SimGitFile[] {
    const dir = this.dirOf(fullName);
    const base = from ?? EMPTY_TREE;
    const names = this.exec(dir, ['diff', '-z', '-M', '--name-status', base, to]).split('\0');
    const counts = this.exec(dir, ['diff', '-z', '-M', '--numstat', base, to]).split('\0');
    const files: SimGitFile[] = [];

    for (let i = 0, j = 0; i < names.length - 1;) {
      const code = names[i]!;
      const renamed = code.startsWith('R');
      const previousPath = renamed ? names[i + 1] : undefined;
      const path = names[renamed ? i + 2 : i + 1]!;
      const [additions = '0', deletions = '0'] = counts[j]!.split('\t');

      i += renamed ? 3 : 2;
      j += renamed ? 3 : 1;

      const binary = additions === '-';
      const patch = binary ? null : this.patchOf(dir, base, to, previousPath ? [previousPath, path] : [path]);

      files.push({
        path,
        ...(previousPath ? { previousPath } : {}),
        status: STATUS[code[0]!] ?? 'modified',
        additions: binary ? 0 : Number(additions),
        deletions: binary ? 0 : Number(deletions),
        patch,
      });
    }

    return files;
  }

  // The paths that changed from one commit to another, renames by their new path.
  changedPaths(fullName: string, from: string, to: string): string[] {
    return this.exec(this.dirOf(fullName), ['diff', '-z', '-M', '--name-only', from, to]).split('\0').filter(Boolean);
  }

  // The blob of a file at a commit; null when it isn't there.
  blobSha(fullName: string, ref: string, path: string): string | null {
    if (ref.startsWith('-')) return null;

    try {
      return this.run(this.dirOf(fullName), ['rev-parse', '--verify', '--quiet', `${ref}:${path.replace(/^\/+/, '')}`]) || null;
    } catch {
      return null;
    }
  }

  // A lightweight tag on the commit.
  tag(fullName: string, name: string, sha: string): void {
    this.run(this.dirOf(fullName), ['update-ref', `refs/tags/${name}`, sha]);
  }

  // A file's bytes or a directory's entries at a commit; null when the path isn't there.
  entryAt(fullName: string, ref: string, path: string): SimGitEntry | null {
    const dir = this.dirOf(fullName);
    const sha = this.commitSha(fullName, ref);
    const clean = path.replace(/^\/+|\/+$/g, '');
    if (!sha) return null;

    const object = `${sha}:${clean}`;
    let type: string;

    try {
      type = this.run(dir, ['cat-file', '-t', object]);
    } catch {
      return null;
    }

    if (type === 'blob')
      return { type: 'file', path: clean, sha: this.run(dir, ['rev-parse', object]), content: this.bytes(dir, ['cat-file', 'blob', object]) };
    if (type !== 'tree') return null;

    const entries = this.exec(dir, ['ls-tree', '-z', '--long', object])
      .split('\0')
      .filter(Boolean)
      .map((line): SimGitTreeEntry => {
        const [meta = '', name = ''] = line.split('\t');
        const [, kind, entrySha = '', size] = meta.split(/\s+/);

        return { type: kind === 'tree' ? 'dir' : 'file', name, path: clean ? `${clean}/${name}` : name, sha: entrySha, size: Number(size) || 0 };
      });

    return { type: 'dir', path: clean, entries };
  }

  // Every entry under a commit, folders too, as GitHub's recursive tree; null when the commit isn't there.
  treeAt(fullName: string, ref: string): { sha: string; entries: SimGitTreeEntry[] } | null {
    const sha = this.commitSha(fullName, ref);
    if (!sha) return null;

    const lines = this.exec(this.dirOf(fullName), ['ls-tree', '-r', '-t', '-z', '--long', sha]).split('\0').filter(Boolean);
    const entries = lines.map((line): SimGitTreeEntry => {
      const [meta = '', path = ''] = line.split('\t');
      const [, kind, entrySha = '', size] = meta.split(/\s+/);

      return { type: kind === 'tree' ? 'dir' : 'file', name: path.split('/').at(-1)!, path, sha: entrySha, size: Number(size) || 0 };
    });

    return { sha, entries };
  }

  // The tree of merging the two commits; null when they conflict.
  mergeTree(fullName: string, base: string, head: string): string | null {
    try {
      return this.run(this.dirOf(fullName), ['merge-tree', '--write-tree', base, head]).split('\n')[0]!;
    } catch (error) {
      if ((error as { status?: number }).status === 1) return null;

      throw error;
    }
  }

  // A commit of the tree with those parents, without moving any branch.
  commitTree(fullName: string, tree: string, parents: string[], message: string): string {
    return this.run(this.dirOf(fullName), ['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', message]);
  }

  // Moves the branch to the sha, if it's still at `from`.
  updateRef(fullName: string, branch: string, sha: string, from: string): void {
    this.run(this.dirOf(fullName), ['update-ref', `refs/heads/${branch}`, sha, from]);
  }

  // The hunks of one file, without the header before the first @@.
  private patchOf(dir: string, from: string, to: string, paths: string[]): string | null {
    const out = this.exec(dir, ['diff', '-M', from, to, '--', ...paths]);
    const at = out.indexOf('\n@@');
    if (at < 0) return null;

    return out.slice(at + 1).replace(/\n$/, '');
  }

  private parseLog(out: string): SimGitCommit[] {
    return out
      .split('\0')
      .filter((record) => record.trim() !== '')
      .map((record) => {
        const [sha = '', parents = '', an = '', ae = '', ad = '', cn = '', ce = '', cd = '', tree = '', ...message] = record.replace(/^\n/, '').split(SEP);

        return {
          sha,
          parents: parents.split(' ').filter(Boolean),
          tree,
          author: { name: an, email: ae, date: ad },
          committer: { name: cn, email: ce, date: cd },
          message: message.join(SEP).replace(/\n+$/, ''),
        };
      });
  }

  private resolve(dir: string, ref: string): string | null {
    try {
      return this.run(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    } catch {
      return null;
    }
  }

  private run(dir: string, args: string[], env: Record<string, string> = {}, input?: string): string {
    return this.exec(dir, args, env, input).trim();
  }

  // The output as git wrote it, without trimming.
  private exec(dir: string, args: string[], env: Record<string, string> = {}, input?: string): string {
    return this.bytes(dir, args, env, input).toString('utf8');
  }

  private bytes(dir: string, args: string[], env: Record<string, string> = {}, input?: string): Buffer {
    return execFileSync('git', args, {
      cwd: dir,
      input,
      env: { ...process.env, ...IDENTITY, GIT_DIR: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  }
}
