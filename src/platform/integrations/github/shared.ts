import { createHash } from 'node:crypto';
import type { Cursor, ExternalRef, IdempotencyKey, IdentityRef, WriteAttempt } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import { nextPageOf, type GithubClient } from './client.js';

// What GitHub's roles share (#501, S3 step 1): repos by name, the hidden
// marker that carries a write's idempotency key, comments that look for it
// before writing, and reading what changed through the issues list.

export interface Repo {
  owner: string;
  name: string;
  fullName: string;
}

export function repoOf(fullName: string): Repo {
  const [owner, name, ...rest] = fullName.split('/');
  if (!owner || !name || rest.length > 0) throw new IntegrationError('invalid', `GitHub: ${fullName} no es owner/repo`);

  return { owner, name, fullName: `${owner}/${name}` };
}

// `owner/repo#N`, the key of an issue or a pull request.
export function parseKey(id: string): { repo: Repo; number: number } | null {
  const match = /^([^/\s]+\/[^#\s]+)#(\d+)$/.exec(id);
  if (!match) return null;

  return { repo: repoOf(match[1]!), number: Number(match[2]) };
}

// With a user's token, who GET /user says it is.
export async function viewerOf(client: GithubClient): Promise<IdentityRef> {
  const { data } = await client.rest<{ id: number; login: string }>('GET', '/user');

  return { id: String(data.id), login: data.login };
}

// The key, percent-encoded, so nothing in it (`-->`, a newline) can close
// the HTML comment early or show up in the rendered body.
export function markerOf(key: IdempotencyKey): string {
  const safe = encodeURIComponent(key).replace(/[-!'()*~.]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

  return `<!-- ronin:key=${safe} -->`;
}

// Whether the body is of something ronin made for a spec (`spec:<id>`).
export const madeForSpec = (body: string | null): boolean => (body ?? '').includes('<!-- ronin:key=spec%3A');

export function withMarker(body: string, marker: string): string {
  return `${body}\n\n${marker}`;
}

// The key marker a body carries, if any: a new body keeps it (updateBody),
// so the work is still found by its key.
export function keptMarker(oldBody: string, newBody: string): string {
  const marker = /<!-- ronin:key=[^\s]+ -->/.exec(oldBody)?.[0];

  return marker && !newBody.includes(marker) ? withMarker(newBody, marker) : newBody;
}

export interface RestComment {
  id: number;
  body: string | null;
  html_url: string;
  user?: { login: string } | null;
  created_at?: string;
}

// A comment on an issue or a pull request's conversation, once per key: the
// one that already carries the key's marker, or a new one with it. On the
// write's first try there's nothing to look for: a long conversation is
// several pages, read for nothing (#548).
export async function commentOnce(
  client: GithubClient,
  repo: Repo,
  number: number,
  body: string,
  key: IdempotencyKey,
  attempt: WriteAttempt = {},
): Promise<{ id: string; url: string }> {
  const marker = markerOf(key);
  const path = `/repos/${repo.fullName}/issues/${number}/comments`;

  const existing = attempt.firstTry ? undefined : (await client.paginate<RestComment>(path)).find((c) => c.body?.includes(marker));
  if (existing) return { id: String(existing.id), url: existing.html_url };

  const { data } = await client.rest<RestComment>('POST', path, { body: withMarker(body, marker) });

  return { id: String(data.id), url: data.html_url };
}

export function commentRef(connectionId: string, comment: { id: string; url: string }): ExternalRef {
  return { connectionId, kind: 'comment', id: comment.id, url: comment.url };
}

// An issue as GitHub's issues list and GET /issues/N give it; a pull
// request comes with `pull_request`.
export interface RestIssue {
  // GitHub's id of it, not its number: what a sub-issue is attached by.
  id?: number;
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  state_reason: 'completed' | 'not_planned' | 'reopened' | 'duplicate' | null;
  assignees: { id: number; login: string }[] | null;
  // Who opened it; GitHub always says, null for a deleted account.
  user?: { id: number; login: string } | null;
  html_url: string;
  created_at?: string;
  updated_at: string;
  pull_request?: unknown;
}

// Where a read of a repo's issues list stopped: the last `updated_at` it
// reached, and a digest of each thing it returned at that very second.
// GitHub's timestamps are whole seconds and `since` includes that second,
// so the next read starts there again and tells apart, by digest, what's
// already been returned from what changed again within the same second.
export interface FeedPosition {
  at: string | null;
  seen: Record<string, string>;
  // The ETag of the list's answer from `at`, when that answer was all of
  // it: the next read from the same place asks If-None-Match, and a 304
  // (nothing changed) doesn't count against the limit (#548).
  etag?: string | null;
}

export const FEED_START: FeedPosition = { at: null, seen: {} };

export interface FeedOptions<T> {
  pageSize: number;
  // What an entry of the list is to the role, or null to skip it (it still
  // moves the position forward).
  view: (issue: RestIssue) => Promise<T | null>;
  // Before the entries of a page: what view needs of all of them, read at once.
  preload?: (issues: RestIssue[]) => Promise<void>;
  // Ask the first page with the ETag of the last read (If-None-Match). Only
  // when view comes from the list alone: the same answer is then the same
  // items. A pull request's view is read elsewhere and can change within
  // the same second without the list changing (a push).
  conditional?: boolean;
}

// One read of a repo's issues list after `from`, oldest change first: one
// page, or more while they're all of the boundary second.
export async function readFeed<T>(
  client: GithubClient,
  repo: Repo,
  from: FeedPosition,
  opts: FeedOptions<T>,
): Promise<{ items: T[]; position: FeedPosition; hasMore: boolean }> {
  const query = new URLSearchParams({ state: 'all', sort: 'updated', direction: 'asc', per_page: String(opts.pageSize) });
  if (from.at) query.set('since', from.at);

  const items: T[] = [];
  const seen: Record<string, string> = {};
  let at = from.at;
  let path: string | null = `/repos/${repo.fullName}/issues?${query}`;
  let hasMore = false;

  const first = path;
  let etag: string | null = null;
  while (path) {
    let page: { data: RestIssue[]; headers: Headers };
    if (path === first) {
      const answer = await client.conditional<RestIssue[]>(path, opts.conditional ? (from.etag ?? null) : null);
      // Nothing changed since the read that left this position.
      if (!answer) return { items: [], position: from, hasMore: false };

      page = answer;
      etag = answer.etag;
    } else {
      page = await client.rest<RestIssue[]>('GET', path);
    }
    await opts.preload?.(page.data);
    let onlyBoundary = true;

    for (const issue of page.data) {
      const updatedAt = issue.updated_at;
      if (updatedAt !== from.at) onlyBoundary = false;
      if (updatedAt !== at) {
        at = updatedAt;
        for (const key of Object.keys(seen)) delete seen[key];
      }

      const item = await opts.view(issue);
      if (item === null) continue;

      const digest = digestOf(item);
      seen[issue.number] = digest;
      if (updatedAt === from.at && from.seen[issue.number] === digest) continue;

      items.push(item);
    }

    const next = nextPageOf(page.headers.get('link'));
    hasMore = next !== null;
    // Another page only while this one was all of the boundary second:
    // otherwise the next read starts again from `since`, and a list that
    // shifted under a page walk can't skip anything.
    path = hasMore && onlyBoundary && page.data.length > 0 ? next : null;
  }

  if (at === from.at) Object.assign(seen, { ...from.seen, ...seen });

  // The ETag is of the answer from `from.at`: it's worth keeping only if
  // the next read asks from there again, and only if that answer was the
  // whole list (a later page can change without the first one changing).
  const keep = opts.conditional && at === from.at && !hasMore && etag;

  return { items, position: { at, seen, ...(keep ? { etag } : {}) }, hasMore };
}

export function isFeedPosition(value: unknown): value is FeedPosition {
  if (typeof value !== 'object' || value === null) return false;

  const { at, seen, etag } = value as Record<string, unknown>;

  return (
    (at === null || typeof at === 'string') && typeof seen === 'object' && seen !== null && (etag === undefined || etag === null || typeof etag === 'string')
  );
}

function digestOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 16);
}

export function encodeCursor(state: unknown): Cursor {
  return Buffer.from(JSON.stringify(state)).toString('base64url');
}

// The cursor's state, if `valid` takes it; otherwise invalid.
export function decodeCursor<T>(cursor: Cursor, valid: (state: unknown) => state is T): T {
  try {
    const state: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    if (!valid(state)) throw new Error('forma');

    return state;
  } catch (error) {
    throw new IntegrationError('invalid', 'GitHub: un cursor que no es de este adaptador', { cause: error });
  }
}
