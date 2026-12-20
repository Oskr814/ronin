import type { RepoEntry } from '@platform/agents/repo-context.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { rootBranchOf } from '@apps/api/dashboard/items/actions/branches.js';

// What is in a repository ronin serves (#1161), for a session of the chat
// whose folder is another's: its files, or where a text is, from ronin's
// own clone, on the base as it last brought it. It only reads git's objects.

const MAX_FILES = 1_000;
const MAX_MATCHES = 100;
const MAX_LINE = 300;

interface Asked {
  path?: string;
  search?: string;
}

const git = async (entry: RepoEntry, args: string[]): Promise<string> =>
  (await host().exec('git', ['-c', 'safe.directory=*', '-C', entry.productRepoPath, ...args], { maxBuffer: 64 * 1024 * 1024, timeout: 30_000 })).stdout;

// As written, never a pattern of git's.
const only = (path: string | undefined) => ['--', ...(path ? [`:(literal)${path}`] : [])];

async function listed(entry: RepoEntry, ref: string, path: string | undefined) {
  const all = (await git(entry, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', ref, ...only(path)])).split('\0').filter(Boolean);

  return { total: all.length, files: all.slice(0, MAX_FILES) };
}

async function found(entry: RepoEntry, ref: string, search: string, path: string | undefined) {
  const args = ['grep', '-z', '-n', '-I', '-i', '-F', '--no-color', '--no-textconv', '-e', search, ref, ...only(path)];
  const out = await git(entry, args).catch((error: { code?: unknown }) => {
    // Nothing found, as grep says it.
    if (error.code === 1) return '';
    throw error;
  });
  const all = out.split('\n').filter(Boolean);
  const matches = all.slice(0, MAX_MATCHES).map((line) => {
    const [file = '', n = '', ...text] = line.split('\0');

    return { path: file.slice(ref.length + 1), line: Number(n), text: text.join('\0').trim().slice(0, MAX_LINE) };
  });

  return { total: all.length, matches };
}

export async function filesIn(entry: RepoEntry, { path, search }: Asked): Promise<{ result: Record<string, unknown> } | { why: string }> {
  const base = rootBranchOf(entry);
  const ref = `origin/${base}`;
  try {
    const read = search ? await found(entry, ref, search, path) : await listed(entry, ref, path);

    return { result: { repo: entry.productRepo, ref: base, ...read } };
  } catch (error) {
    log.error(`chat: no se pudieron leer los archivos de ${entry.productRepo}`, error);

    // tone: keep, an answer to the agent.
    return { why: `No se pudieron leer los archivos de ${entry.productRepo}: si se agregó hace poco, ronin todavía lo está preparando.` };
  }
}
