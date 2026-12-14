import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { workshopDirFor } from '@platform/agents/workshop.js';
import { workshopDiff } from '@platform/git/workshop-commits.js';
import { ReadCache } from '@platform/cache/read-cache.js';
import { pendingChanges } from '@domains/review/companion/changes-store.js';
import { commitView, type PrCommit, type PrFile } from './files-view.js';

// A PR's commits in Archivos (#946): the ones on its host, read through the
// repo's code integration (#970), and the changes
// asked of its companion (#898, part 6), committed in its workshop and not
// sent yet. One of them, or the unsent ones together, shown read only.

// GitHub lists only the first 250 of a pull request.
const MAX_PR_COMMITS = 250;

export interface UnsentCommit {
  sha: string;
  subject: string;
  // Who asked for it, and when.
  by: string;
  at: string;
  files: number;
}

export interface CommitsView {
  commits: PrCommit[];
  unsent: UnsentCommit[];
  // The host listed as many as it gives: there may be more.
  more: boolean;
}

// What a commit view shows: «unsent» is the unsent ones together.
export const UNSENT = 'unsent';

// The PR's commits after one up to a later one (<from>..<to>): what came
// since the person's last visit (#955).
export const RANGE = /^(\w+)\.\.(\w+)$/;

export class CommitGone extends Error {}

const commitsCache = new ReadCache<PrCommit[]>({
  label: (key) => `los commits de ${key}`,
  ttlMs: () => config.dashboard.githubTtlSeconds * 1000,
  forgetMs: 30 * 60_000,
  failed: (_previous, _message, error) => {
    throw error;
  },
});

function prCommits(entry: RepoEntry, pr: number): Promise<PrCommit[]> {
  const key = `${entry.productRepo}#${pr}`;

  const read = async () => {
    const repo = await codeOf(entry.productRepo);

    return (await repo.code.changeCommits(repo.change(pr))).map(commitView);
  };

  return commitsCache.get(key, read, { tags: [entry.productRepo, key] });
}

// After a push to the PR (a webhook, the changes sent): read again.
export function expireCommits(repo: string, pr?: number): void {
  commitsCache.expire(pr === undefined ? repo : `${repo}#${pr}`);
}

async function unsentOf(entry: RepoEntry, pr: number): Promise<UnsentCommit[]> {
  const pending = await pendingChanges(getDb(), entry.productRepo, pr);

  return pending
    .filter((c) => c.commitSha)
    .map((c) => ({ sha: c.commitSha!, subject: c.subject ?? c.request.split('\n')[0]!, by: c.askedBy, at: c.askedAt, files: c.files.length }));
}

export async function commitsOf(entry: RepoEntry, pr: number): Promise<CommitsView> {
  const [commits, unsent] = await Promise.all([prCommits(entry, pr), unsentOf(entry, pr)]);

  return { commits, unsent, more: commits.length >= MAX_PR_COMMITS };
}

// A commit never changes, so what was read of one stays (the last MAX_READ).
const MAX_READ = 100;
const read = new Map<string, Promise<PrFile[]>>();

function remembered(key: string, fn: () => Promise<PrFile[]>): Promise<PrFile[]> {
  const known = read.get(key);
  if (known) return known;

  const reading = fn().catch((error) => {
    read.delete(key);
    throw error;
  });
  read.set(key, reading);
  while (read.size > MAX_READ) read.delete(read.keys().next().value!);

  return reading;
}

// The files of `ref`: one of the PR's commits, one not sent yet, the
// unsent ones together, or the PR's from one of its commits to another.
// Only those: never any commit of the repo.
export async function commitFiles(entry: RepoEntry, pr: number, ref: string): Promise<PrFile[]> {
  const unsent = await unsentOf(entry, pr);
  const repo = entry.productRepo;

  if (ref === UNSENT || unsent.some((c) => c.sha === ref)) {
    if (!unsent.length) throw new CommitGone('ya no hay cambios sin enviar');

    const from = ref === UNSENT ? unsent[0]!.sha : ref;
    const to = ref === UNSENT ? unsent.at(-1)!.sha : ref;

    return remembered(`${repo}@${from}^..${to}`, async () => {
      const code = await codeOf(repo);
      const { branch } = await code.code.getChange(code.change(pr));

      // The workshop's folder is the active repo's.
      return withActiveRepo(entry, () =>
        workshopDiff(workshopDirFor(branch), `${from}^`, to).catch(() => {
          throw new CommitGone('ese commit ya no está en el taller');
        }),
      );
    });
  }

  const range = RANGE.exec(ref);
  if (range) {
    const from = range[1]!;
    const to = range[2]!;
    const shas = new Set((await prCommits(entry, pr)).map((c) => c.sha));
    if (!shas.has(from) || !shas.has(to)) throw new CommitGone('esos commits no son del pull request');

    return remembered(`${repo}@${from}..${to}`, async () => {
      const code = await codeOf(repo);

      return code.code.compareFiles(code.project, from, to);
    });
  }

  if (!(await prCommits(entry, pr)).some((c) => c.sha === ref)) throw new CommitGone('ese commit no es del pull request');

  return remembered(`${repo}@${ref}`, async () => {
    const code = await codeOf(repo);

    return code.code.commitFiles(code.project, ref);
  });
}

export function resetCommitsCache(): void {
  commitsCache.clear();
  read.clear();
}
