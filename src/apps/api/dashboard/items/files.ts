import { WORKING_EVERY_MS } from '@apps/api/jobs/watch/cadence.js';
import { WORKING_MS } from '@apps/api/jobs/watch/store.js';
import { config } from '@platform/config/config.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { DomainError } from '@platform/errors.js';
import { ReadCache } from '@platform/cache/read-cache.js';
import type { IdentityRef } from '@platform/integrations/contract/common.js';
import type { FileTree } from '@platform/integrations/contract/code-content.js';
import type { PendingReview } from '@platform/integrations/contract/code-review.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf, personIdentity, type RepoCode } from '@platform/integrations/registry/code-of.js';
import { threadView, type PrFiles } from './files-view.js';

// A PR's "Files changed" on the dashboard (#111): its files with their
// patches, and its review threads where the diff puts them. Read through
// the repo's code integration (#970) with the connection's own credential
// when the Archivos tab is opened, never for the sidebar, and cached like
// an item's page (items/detail.ts): config.dashboard.githubTtlSeconds, or
// sooner when one of the item's runs started or ended since, or a write or
// a webhook changed it (expireFiles).

async function fetchFiles(entry: RepoEntry, prNumber: number): Promise<PrFiles> {
  const repo = await codeOf(entry.productRepo);
  const ref = repo.change(prNumber);
  const [{ author, headSha, baseSha, files }, threads] = await Promise.all([repo.code.changeFiles(ref), repo.code.threads(ref)]);

  return {
    fetchedAt: new Date().toISOString(),
    author: author?.login ?? '',
    authorRef: author,
    headSha,
    baseSha,
    files,
    threads: threads.map(threadView),
  };
}

// PRs nobody opened in a while are dropped, so the cache doesn't grow with every PR ever opened.
const cache = new ReadCache<PrFiles>({
  label: (key) => `los archivos de ${key}`,
  // With its page (detail.ts), at the same pace.
  background: { forMs: WORKING_MS, everyMs: WORKING_EVERY_MS },
  ttlMs: () => config.dashboard.githubTtlSeconds * 1000,
  forgetMs: 30 * 60_000,
  failed: (previous, error) => ({
    ...(previous ?? { fetchedAt: '', author: '', authorRef: null, headSha: '', baseSha: '', files: [], threads: [] }),
    error,
  }),
});

export function prFiles(entry: RepoEntry, prNumber: number, changedSince = 0, now = Date.now()): Promise<PrFiles> {
  const key = `${entry.productRepo}#${prNumber}`;
  return cache.get(key, () => fetchFiles(entry, prNumber), { tags: [entry.productRepo, key], changedSince, now });
}

// Someone looks at the PR: read again if its last read is older than `maxAgeMs` (ReadCache.fresh).
export function freshFiles(entry: RepoEntry, prNumber: number, maxAgeMs: number): Promise<boolean> {
  const key = `${entry.productRepo}#${prNumber}`;
  return cache.fresh(key, () => fetchFiles(entry, prNumber), { tags: [entry.productRepo, key], maxAgeMs });
}

// After a write to the PR (or, without it, to any of the repo's): read
// again right away; `wait` as in expireDetails.
export function expireFiles(repo: string, prNumber?: number, { wait = false }: { wait?: boolean } = {}): void {
  cache.expire(prNumber === undefined ? repo : `${repo}#${prNumber}`, { wait });
}

// Each person's own on a PR (#368): the files they marked as viewed and
// their pending review, read as them (personIdentity), each only if the
// integration has it (capabilities viewedFiles and pendingReview). Cached per person and PR, so
// every tab of Archivos polling it doesn't read it each time; read again
// once that person writes on the PR (their next request waits for it) or a
// review of it comes in by webhook. A failed read fails the request, as
// before: none viewed isn't something to show on a guess.
export interface PersonFiles {
  viewed: string[];
  review: PendingReview | null;
}

// Who the person is in the repo's integration; null without an account
// connected (#617): then there's nothing of theirs to read.
export async function personOf(login: string, repo: RepoCode): Promise<IdentityRef | null> {
  try {
    return await personIdentity(login, repo);
  } catch (error) {
    if (error instanceof IntegrationError && error.code === 'unauthorized') return null;
    throw error;
  }
}

async function readPerson(login: string, repoName: string, prNumber: number): Promise<PersonFiles> {
  const repo = await codeOf(repoName);
  const as = await personOf(login, repo);
  if (!as) return { viewed: [], review: null };

  const ref = repo.change(prNumber);
  const { viewed, pendingReviews } = repo.code;
  const [seen, review] = await Promise.all([viewed ? viewed.viewedFiles(ref, as) : [], pendingReviews ? pendingReviews.pendingReview(ref, as) : null]);

  return { viewed: seen, review };
}

const mine = new ReadCache<PersonFiles>({
  label: (key) => `lo de ${key}`,
  ttlMs: () => config.dashboard.githubTtlSeconds * 1000,
  forgetMs: 30 * 60_000,
  // The error as it came: a token GitHub no longer takes asks to connect the account again.
  failed: (previous, _message, error) => {
    if (previous) return previous;
    throw error;
  },
});

const personTag = (login: string, repo: string, prNumber: number) => `${login}:${repo}#${prNumber}`;

export function personFiles(login: string, repo: string, prNumber: number): Promise<PersonFiles> {
  return mine.get(personTag(login, repo, prNumber), () => readPerson(login, repo, prNumber), {
    tags: [personTag(login, repo, prNumber), `${repo}#${prNumber}`],
  });
}

// Opening a PR's page reads ahead what Archivos and the decision bar will
// ask for (#504, service.ts warmFiles): its files, and the person's own.
// Only what isn't kept yet: the page asks for its detail every 30 s, and
// this mustn't keep re-reading a PR nobody opens Archivos on. Once kept,
// it's read again as always, when someone asks for it.
export async function warmPrFiles(entry: RepoEntry, prNumber: number, session: { login: string }): Promise<void> {
  const key = `${entry.productRepo}#${prNumber}`;
  await Promise.all([
    cache.has(key) ? null : prFiles(entry, prNumber),
    mine.has(personTag(session.login, entry.productRepo, prNumber)) ? null : personFiles(session.login, entry.productRepo, prNumber),
  ]);
}

// Their pending review as it's kept, for a write that goes with it (#504,
// withKnown in decision.ts): what Archivos read, without asking GitHub again.
// Undefined when it can't be had: the write reads it itself.
export async function knownPending(session: { login: string }, repo: string, prNumber: number): Promise<PendingReview | null | undefined> {
  try {
    return (await personFiles(session.login, repo, prNumber)).review;
  } catch {
    return undefined;
  }
}

// After the person wrote on the PR: their next request waits for a fresh
// read. `wait: false` when the write didn't touch what's kept (a decision
// without a pending review, #504): it's read again meanwhile, and what's
// there is served.
export function expirePersonFiles(login: string, repo: string, prNumber: number, { wait = true }: { wait?: boolean } = {}): void {
  mine.expire(personTag(login, repo, prNumber), { wait });
}

// A review of the PR came in: everyone's, read again for whoever has it open.
export function expireReviewsOf(repo: string, prNumber: number): void {
  mine.expire(`${repo}#${prNumber}`);
}

// A file's text at a commit, for "show more lines" around a hunk. A commit
// never changes, so what was read stays (the last MAX_CONTENTS of them).
const MAX_CONTENTS = 200;
// Past this the page offers GitHub instead of expanding.
export const MAX_CONTENT_BYTES = 1024 * 1024;
const contents = new Map<string, Promise<string | null>>();

export function fileContent(entry: RepoEntry, sha: string, path: string): Promise<string | null> {
  const key = `${entry.productRepo}@${sha}:${path}`;
  const known = contents.get(key);
  if (known) {
    // Most recently used goes last, so the oldest is the first to go.
    contents.delete(key);
    contents.set(key, known);
    return known;
  }
  const reading = codeOf(entry.productRepo)
    .then((repo) => repo.code.fileAt(repo.project, sha, path))
    .then((text) => (Buffer.byteLength(text) > MAX_CONTENT_BYTES ? null : text))
    .catch((error) => {
      contents.delete(key);
      throw error;
    });
  contents.set(key, reading);
  while (contents.size > MAX_CONTENTS) contents.delete(contents.keys().next().value!);
  return reading;
}

// Every file of the repository at a commit (#1146), kept as the texts are.
const MAX_TREES = 20;
const trees = new Map<string, Promise<FileTree>>();

export function repoTree(entry: RepoEntry, sha: string): Promise<FileTree> {
  const key = `${entry.productRepo}@${sha}`;
  const known = trees.get(key);
  trees.delete(key);
  const reading =
    known ??
    codeOf(entry.productRepo)
      .then((repo) => repo.code.treeAt(repo.project, sha))
      .catch((error) => {
        trees.delete(key);
        throw error;
      });
  trees.set(key, reading);
  while (trees.size > MAX_TREES) trees.delete(trees.keys().next().value!);

  return reading;
}

// One of them as the page shows it: its text, or why it has none. What's too
// big isn't downloaded, when the tree says its size.
export type WholeFile = { text: string } | { text: null; why: 'binary' | 'large' };

export async function wholeFile(entry: RepoEntry, sha: string, path: string): Promise<WholeFile> {
  const { files, more } = await repoTree(entry, sha);
  const file = files.find((f) => f.path === path);
  if (!file && !more) throw new DomainError('El archivo no está en ese commit', { status: 404 });
  if (file?.size && file.size > MAX_CONTENT_BYTES) return { text: null, why: 'large' };

  const text = await fileContent(entry, sha, path);
  if (text === null) return { text, why: 'large' };

  return text.includes('\0') ? { text: null, why: 'binary' } : { text };
}

export function resetFilesCache(): void {
  trees.clear();
  cache.clear();
  mine.clear();
  contents.clear();
}
