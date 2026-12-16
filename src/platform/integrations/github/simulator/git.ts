import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

// The simulated GitHub's code (#1018): one bare repo per repository, under
// the root, at <owner>/<repo>.git, as git-http-backend serves it. Commits
// are written with plumbing (no worktree), so the simulator can seed and
// push code on its own; people push over HTTP (git-http.ts).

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
    return join(this.root, `${fullName}.git`);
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
          this.run(dir, ['update-index', '--force-remove', path], env);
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

  private resolve(dir: string, ref: string): string | null {
    try {
      return this.run(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    } catch {
      return null;
    }
  }

  private run(dir: string, args: string[], env: Record<string, string> = {}, input?: string): string {
    const out = execFileSync('git', args, {
      cwd: dir,
      input,
      env: { ...process.env, ...IDENTITY, GIT_DIR: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    return out.toString('utf8').trim();
  }
}
