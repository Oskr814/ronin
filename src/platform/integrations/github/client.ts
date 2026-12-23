import { IntegrationError, type IntegrationErrorCode } from '../contract/errors.js';
import { countCall } from '../calls.js';
import { timedGithub } from '@platform/timing.js';
import { PRIMARY_RATE_LIMIT_RE, UNKNOWN_GITHUB_RESET_MS, readRateLimit, type RateLimitReading } from './rate-limit-headers.js';

// The GitHub API as the integration adapters call it (#501, S3 step 1): a
// token and a base URL given explicitly, no activeRepo(), no config, no gh
// CLI. Every failure comes out as an IntegrationError, so the adapters and
// the outbox decide with its code alone (docs/INTEGRATIONS.md §4, §7).

const DEFAULT_TIMEOUT_MS = 30_000;

// A secondary limit without Retry-After: GitHub asks to wait at least a minute.
const SECONDARY_RESET_MS = 60_000;

const SECONDARY_RATE_LIMIT_RE = /secondary rate limit|abuse detection/i;

const ALREADY_EXISTS_RE = /already exists/i;

export interface GithubClientOptions {
  // A token, or how to get the current one: a GitHub App's installation
  // token runs out in an hour and is minted again (#610).
  token: string | (() => Promise<string>);
  // The REST root: https://api.github.com, a GHES' /api/v3, or the simulator.
  baseUrl: string;
  // Defaults to `${baseUrl}/graphql`.
  graphqlUrl?: string;
  timeoutMs?: number;
  // Every answer's rate limit reading, for whoever keeps the quotas. A
  // failure here never changes the call's result.
  onRateLimit?: (reading: RateLimitReading) => void | Promise<void>;
  now?: () => Date;
}

export interface GithubResponse<T> {
  status: number;
  data: T;
  headers: Headers;
}

interface GraphqlError {
  type?: string;
  message: string;
  path?: (string | number)[];
}

export class GithubClient {
  readonly baseUrl: string;
  private readonly graphqlUrl: string;
  private readonly token: string | (() => Promise<string>);
  private readonly timeoutMs: number;
  private readonly onRateLimit?: GithubClientOptions['onRateLimit'];
  private readonly now: () => Date;
  // The last reading of each limit (core for REST, graphql) this client's
  // answers told: what the token has left, for the adapters' quota().
  private readonly limits = new Map<string, RateLimitReading>();

  constructor(opts: GithubClientOptions) {
    this.token = opts.token;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.graphqlUrl = opts.graphqlUrl ?? `${this.baseUrl}/graphql`;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.onRateLimit = opts.onRateLimit;
    this.now = opts.now ?? (() => new Date());
  }

  // `path` from the API's root (/repos/o/r/pulls), or a whole URL under it
  // (a page's next, from Link). A 204 gives data null.
  async rest<T = unknown>(method: string, path: string, body?: unknown): Promise<GithubResponse<T>> {
    const label = `${method} ${path}`;
    const response = await this.send(method, this.urlOf(path), label, body);
    const text = await this.textOf(response, label);

    await this.noteRateLimit(readRateLimit(response.headers, response.status, this.now()), bucketOf(response.headers, 'core'));
    if (!response.ok) throw this.errorOf(label, response, text);

    return { status: response.status, data: this.parse<T>(text, label), headers: response.headers };
  }

  // A GET asked only if it changed since `etag` (If-None-Match): a 304,
  // which GitHub doesn't count against the limit, comes back as null. The
  // answer carries the ETag to ask with next time.
  async conditional<T = unknown>(path: string, etag: string | null): Promise<(GithubResponse<T> & { etag: string | null }) | null> {
    const label = `GET ${path}`;
    const response = await this.send('GET', this.urlOf(path), label, undefined, etag ? { 'If-None-Match': etag } : {});
    const text = await this.textOf(response, label);

    await this.noteRateLimit(readRateLimit(response.headers, response.status, this.now()), bucketOf(response.headers, 'core'));
    if (response.status === 304) return null;
    if (!response.ok) throw this.errorOf(label, response, text);

    return { status: response.status, data: this.parse<T>(text, label), headers: response.headers, etag: response.headers.get('etag') };
  }

  // A GET whose answer is text and not JSON (#970): a job's log, a file's
  // raw contents. A redirect (a log is served from elsewhere) is followed
  // without the token.
  async text(path: string, accept = 'application/vnd.github.raw'): Promise<string> {
    const label = `GET ${path}`;
    const response = await this.send('GET', this.urlOf(path), label, undefined, { Accept: accept });
    const text = await this.textOf(response, label);

    await this.noteRateLimit(readRateLimit(response.headers, response.status, this.now()), bucketOf(response.headers, 'core'));
    if (!response.ok) throw this.errorOf(label, response, text);

    return text;
  }

  // Every page of a list, following Link's next. 100 per page unless the
  // path says otherwise.
  async paginate<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    let next: string | null = /[?&]per_page=/.test(path) ? path : `${path}${path.includes('?') ? '&' : '?'}per_page=100`;

    while (next) {
      const page: GithubResponse<T[]> = await this.rest<T[]>('GET', next);
      if (!Array.isArray(page.data)) throw new IntegrationError('invalid', `GitHub GET ${path}: no es una lista`);

      items.push(...page.data);
      next = nextPageOf(page.headers.get('link'));
    }

    return items;
  }

  // GraphQL's data; its errors as IntegrationError, including the rate
  // limit it answers with a 200. With `missingOk`, a query that reads many
  // things at once (aliases, #548) gets its data when every error is a
  // NOT_FOUND of one of them: that field comes null, the rest is there.
  async graphql<T = unknown>(query: string, variables: Record<string, unknown> = {}, opts: { missingOk?: boolean } = {}): Promise<T> {
    const label = `graphql ${operationOf(query)}`;
    const response = await this.send('POST', this.graphqlUrl, label, { query, variables });
    const text = await this.textOf(response, label);
    const reading = readRateLimit(response.headers, response.status, this.now());
    const bucket = bucketOf(response.headers, 'graphql');

    if (!response.ok) {
      await this.noteRateLimit(reading, bucket);
      throw this.errorOf(label, response, text);
    }

    const body = this.parse<{ data?: T; errors?: GraphqlError[] }>(text, label);
    const errors = body?.errors ?? [];
    const limited = errors.find((e) => e.type === 'RATE_LIMITED');

    if (limited) {
      const resetAt = reading?.resetAt ? new Date(reading.resetAt) : new Date(this.now().getTime() + UNKNOWN_GITHUB_RESET_MS);
      await this.noteRateLimit({ ...reading, exhausted: true, resetAt: resetAt.toISOString() }, bucket);

      throw new IntegrationError('rate_limited', `GitHub ${label}: ${limited.message} (RATE_LIMITED)`, { resetAt });
    }

    await this.noteRateLimit(reading, bucket);
    if (opts.missingOk && body?.data && errors.every((e) => e.type === 'NOT_FOUND')) return body.data;
    if (errors.length > 0) {
      const first = errors[0]!;
      const message = `GitHub ${label}: ${errors.map((e) => `${e.message}${e.type ? ` (${e.type})` : ''}`).join('; ')}`;

      throw new IntegrationError(graphqlCodeOf(first.type), message);
    }

    return body?.data as T;
  }

  // Only under the base URL: a Link that points elsewhere doesn't get the token.
  private urlOf(path: string): string {
    if (/^https?:\/\//.test(path)) {
      if (!path.startsWith(`${this.baseUrl}/`)) throw new IntegrationError('invalid', `GitHub: URL fuera de ${this.baseUrl}: ${path}`);

      return path;
    }

    return `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
  }

  private async send(method: string, url: string, label: string, body: unknown, extra: Record<string, string> = {}): Promise<Response> {
    let token: string;
    try {
      token = typeof this.token === 'string' ? this.token : await this.token();
    } catch (error) {
      if (error instanceof IntegrationError) throw error;
      throw networkError(label, error);
    }
    // Counted in the tick's and the API's github (timing.ts), as githubFetch's
    // are: without it, a tick of GraphQL listings said 0 calls.
    try {
      const response = await timedGithub(() =>
        fetch(url, {
          method,
          headers: {
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'ronin',
            Authorization: `Bearer ${token}`,
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...extra,
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(this.timeoutMs),
        }),
      );
      countCall('github', response.status === 304);

      return response;
    } catch (error) {
      throw networkError(label, error);
    }
  }

  private async textOf(response: Response, label: string): Promise<string> {
    try {
      return await response.text();
    } catch (error) {
      throw networkError(label, error);
    }
  }

  // A 2xx that isn't JSON is a proxy or a half answer: worth another try.
  private parse<T>(text: string, label: string): T {
    if (text.trim() === '') return null as T;

    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new IntegrationError('transient', `GitHub ${label}: la respuesta no es JSON`, { cause: error });
    }
  }

  private errorOf(label: string, response: Response, text: string): IntegrationError {
    const { status, headers } = response;
    const { message, details, alreadyExists } = messageOf(text);
    const words = [message, ...details].filter(Boolean).join('; ');
    const full = `GitHub ${label}: ${words || response.statusText} (HTTP ${status})`;
    const resetAt = rateLimitResetOf(status, headers, words, this.now());

    if (resetAt) return new IntegrationError('rate_limited', full, { resetAt });

    return new IntegrationError(restCodeOf(status, alreadyExists), full);
  }

  // The last reading of each limit this client has seen; none before its first answer.
  rateLimits(): RateLimitReading[] {
    return [...this.limits.values()];
  }

  private async noteRateLimit(reading: RateLimitReading | null, bucket: string): Promise<void> {
    if (!reading) return;

    this.limits.set(bucket, reading);
    if (!this.onRateLimit) return;

    try {
      await this.onRateLimit(reading);
    } catch {
      // The quotas are a side note: the call's result stands.
    }
  }
}

// Which limit an answer counts against, as GitHub names it.
function bucketOf(headers: Headers, fallback: string): string {
  return headers.get('x-ratelimit-resource') ?? fallback;
}

// When a refused answer is a rate limit, when it resets; null otherwise.
// Primary: nothing left (x-ratelimit-remaining 0) or GitHub's words for it.
// Secondary: Retry-After, or its words. A 429 is always a limit.
export function rateLimitResetOf(status: number, headers: Headers, message: string, now: Date): Date | null {
  if (status !== 403 && status !== 429) return null;

  const remaining = headers.get('x-ratelimit-remaining');
  const reset = numberOf(headers.get('x-ratelimit-reset'));
  const retryAfter = numberOf(headers.get('retry-after'));
  const primary = remaining?.trim() === '0' || PRIMARY_RATE_LIMIT_RE.test(message);
  const secondary = retryAfter !== undefined || SECONDARY_RATE_LIMIT_RE.test(message);

  if (!primary && !secondary && status !== 429) return null;
  if (retryAfter !== undefined) return new Date(now.getTime() + retryAfter * 1000);
  if (primary && reset !== undefined) return new Date(reset * 1000);

  return new Date(now.getTime() + (primary ? UNKNOWN_GITHUB_RESET_MS : SECONDARY_RESET_MS));
}

function restCodeOf(status: number, alreadyExists: boolean): IntegrationErrorCode {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404 || status === 410) return 'not_found';
  // 405: GitHub's "not mergeable" (draft, checks, reviews); 409: a head that moved.
  if (status === 405 || status === 409) return 'conflict';
  if (status === 422) return alreadyExists ? 'conflict' : 'invalid';
  if (status === 408 || status >= 500) return 'transient';

  return 'invalid';
}

function graphqlCodeOf(type: string | undefined): IntegrationErrorCode {
  if (type === 'NOT_FOUND') return 'not_found';
  if (type === 'FORBIDDEN') return 'forbidden';

  return 'invalid';
}

// GitHub's own words for a failed answer, and for a 422 what failed in it.
function messageOf(text: string): { message: string; details: string[]; alreadyExists: boolean } {
  try {
    const body = JSON.parse(text) as { message?: string; errors?: Array<{ message?: string; code?: string; field?: string; resource?: string } | string> };
    const errors = body.errors ?? [];
    const details = errors
      .map((e) => (typeof e === 'string' ? e : (e.message ?? [e.resource, e.field, e.code].filter(Boolean).join(' '))))
      .filter((d): d is string => Boolean(d));
    const alreadyExists =
      ALREADY_EXISTS_RE.test(body.message ?? '') ||
      details.some((d) => ALREADY_EXISTS_RE.test(d)) ||
      errors.some((e) => typeof e !== 'string' && e.code === 'already_exists');

    return { message: body.message ?? '', details, alreadyExists };
  } catch {
    return { message: text.trim().slice(0, 300), details: [], alreadyExists: false };
  }
}

// Network failures and timeouts: another try may work.
function networkError(label: string, error: unknown): IntegrationError {
  const e = error as Error & { cause?: { code?: string } };
  const timedOut = e.name === 'TimeoutError' || e.name === 'AbortError';
  const why = timedOut ? 'timeout' : (e.cause?.code ?? e.message);

  return new IntegrationError('transient', `GitHub ${label}: ${why}`, { cause: error });
}

// The next page's URL in a Link header, if there is one.
export function nextPageOf(link: string | null): string | null {
  if (!link) return null;

  for (const part of link.split(',')) {
    const match = /<([^>]+)>;\s*rel="next"/.exec(part);
    if (match) return match[1]!;
  }

  return null;
}

// The operation's name, for the logs: `query ChangedIssues(...)` → ChangedIssues.
export function operationOf(query: string): string {
  return /^\s*(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? 'anonymous';
}

function numberOf(value: string | null): number | undefined {
  return value !== null && /^\d+$/.test(value.trim()) ? Number(value) : undefined;
}
