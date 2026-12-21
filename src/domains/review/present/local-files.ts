import { activeRepo } from '@platform/agents/repo-context.js';
import { host } from '@platform/host/host.js';
import type { ChangedFile, ChangedFileStatus } from '@platform/integrations/contract/code-content.js';

// A change's files from ronin's repo, as GitHub would give them (#1220): for
// a commit staged and not published yet, which GitHub doesn't have. The
// same hunks, three lines of context, renames found, so a finding made on
// them lands where Archivos draws it once the PR is open.

const STATUS: Record<string, ChangedFileStatus> = { A: 'added', D: 'removed', M: 'modified', T: 'changed', R: 'renamed', C: 'copied' };

// A branch's files at a commit, against where it left its base: the diff a
// PR on them shows. The base fetched first, the commit too if it isn't here.
// `paths`: only those files, for a diff that may be huge (#1244).
export async function branchFilesAt(base: string, sha: string, paths?: string[]): Promise<ChangedFile[]> {
  const git = async (args: string[]) => (await host().exec('git', args, { cwd: activeRepo().productRepoPath })).stdout.trim();
  await git(['fetch', '--quiet', 'origin', base]).catch(() => {});
  if (!(await git(['cat-file', '-t', sha]).catch(() => ''))) await git(['fetch', '--quiet', 'origin', sha]).catch(() => {});
  const mergeBase = await git(['merge-base', `origin/${base}`, sha]);

  return localChangedFiles(mergeBase, sha, paths);
}

export async function localChangedFiles(from: string, to: string, paths?: string[]): Promise<ChangedFile[]> {
  const git = async (args: string[]) => (await host().exec('git', args, { cwd: activeRepo().productRepoPath })).stdout;
  const only = paths ? ['--', ...paths] : [];
  const names = (await git(['diff', '-z', '-M', '--name-status', from, to, ...only])).split('\0');
  const counts = (await git(['diff', '-z', '-M', '--numstat', from, to, ...only])).split('\0');
  const files: ChangedFile[] = [];

  for (let i = 0, j = 0; i < names.length - 1;) {
    const code = names[i]!;
    const moved = code.startsWith('R') || code.startsWith('C');
    const previousPath = moved ? names[i + 1] : undefined;
    const path = names[moved ? i + 2 : i + 1]!;
    const [additions = '0', deletions = '0'] = (counts[j] ?? '').split('\t');
    i += moved ? 3 : 2;
    j += moved ? 3 : 1;

    // Binary: no lines to count, no patch, as GitHub shows it.
    const binary = additions === '-';
    const patch = binary
      ? null
      : hunksOf(await git(['diff', '-M', '--no-color', '--no-ext-diff', '-U3', from, to, '--', ...(previousPath ? [previousPath] : []), path]));
    files.push({
      path,
      ...(previousPath ? { previousPath } : {}),
      status: STATUS[code[0]!] ?? 'modified',
      additions: binary ? 0 : Number(additions),
      deletions: binary ? 0 : Number(deletions),
      ...(patch ? { patch } : {}),
    });
  }

  return files;
}

// From its first hunk on, as GitHub's patch.
function hunksOf(diff: string): string | null {
  const at = diff.indexOf('\n@@');

  return at < 0 ? null : diff.slice(at + 1).replace(/\n$/, '');
}
