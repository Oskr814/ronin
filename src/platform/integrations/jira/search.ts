import type { Cursor } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { JiraClient } from './client.js';
import { FIELDS, PROPERTY, type JiraIssueNode, type JiraSearchPage } from './types.js';

// JIRA's issue search (JQL) and the cursor of what changed.
//
// JQL compares dates by the minute, in the time zone of the account the
// token is of: a read asks from the minute of the cursor in that zone, and
// leaves out what changed before the cursor's exact moment, or at that
// moment and was already read.

export interface SearchOptions {
  max: number;
  token?: string;
  // Also the issue property with ronin's key.
  withKey?: boolean;
  // Other fields than the ones of every read.
  fields?: string;
}

export async function searchIssues(client: JiraClient, jql: string, opts: SearchOptions): Promise<JiraSearchPage> {
  const params = new URLSearchParams({ jql, maxResults: String(opts.max), fields: opts.fields ?? FIELDS });
  if (opts.withKey) params.set('properties', PROPERTY);
  if (opts.token) params.set('nextPageToken', opts.token);

  const page = await client.request<JiraSearchPage>('GET', `/rest/api/3/search/jql?${params}`);

  return { issues: page.issues ?? [], ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}), isLast: page.isLast ?? !page.nextPageToken };
}

// A text for JQL between quotes.
export function quoted(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// The words of a search, without the characters JIRA's text search reads
// as operators (+ - && || ! ( ) { } [ ] ^ " ~ * ? : \ /).
export function searchWords(query: string): string {
  return query
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// The moment, by the minute, as JQL reads it in the account's time zone.
export function jqlMinute(iso: string, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );

  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export const updatedOf = (n: JiraIssueNode) => new Date(n.fields.updated).toISOString();

// From when to read, the issues already read at that exact moment, and, in
// the middle of a read of several pages, where it goes.
export interface JiraCursor {
  since: string | null;
  seen: string[];
  token?: string;
  // While paging: the latest change read so far, and its issues.
  max?: string;
  maxIds?: string[];
}

export const encodeCursor = (c: JiraCursor): Cursor => Buffer.from(JSON.stringify(c)).toString('base64url');

export function decodeCursor(cursor: Cursor | null): JiraCursor {
  if (!cursor) return { since: null, seen: [] };
  try {
    const c = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as JiraCursor;
    if (!Array.isArray(c.seen) || (c.since !== null && typeof c.since !== 'string')) throw new Error('sin since');
    return c;
  } catch {
    throw new IntegrationError('invalid', 'ese cursor no es de JIRA');
  }
}

// One page of what changed after the cursor: the issues, and the cursor
// after them.
export function nextPage(c: JiraCursor, page: JiraSearchPage): { issues: JiraIssueNode[]; next: JiraCursor; hasMore: boolean } {
  const issues = page.issues.filter((n) => {
    const at = updatedOf(n);
    return !(c.since && (at < c.since || (at === c.since && c.seen.includes(n.id))));
  });

  let max = c.max ?? c.since;
  let maxIds = c.max ? [...(c.maxIds ?? [])] : [...c.seen];
  for (const n of page.issues) {
    const at = updatedOf(n);
    if (!max || at > max) [max, maxIds] = [at, [n.id]];
    else if (at === max && !maxIds.includes(n.id)) maxIds.push(n.id);
  }

  const hasMore = Boolean(page.nextPageToken) && !page.isLast;
  const next: JiraCursor = hasMore
    ? { since: c.since, seen: c.seen, token: page.nextPageToken, ...(max ? { max, maxIds } : {}) }
    : { since: max, seen: maxIds };

  return { issues, next, hasMore };
}
