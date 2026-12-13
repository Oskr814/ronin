import type { IdentityRef } from '@platform/integrations/contract/common.js';
import { GithubClient, operationOf } from '../client.js';
import { GithubCode } from '../code.js';
import { GithubIssues } from '../issues.js';

// GitHub's answers, recorded with the real API's shape (the data invented),
// for the tests of code/ (#970): a `fetch` that answers each request with
// the first answer not yet given that matches it, and notes what was sent.
// Only for tests: out of tsconfig.build.json.

export const API = 'https://api.github.test';

export const REPO = 'northwind/shoppingcart';

export const BOT: IdentityRef = { id: '9001', login: 'ronin[bot]' };

export const ANA: IdentityRef = { id: '501', login: 'ana' };

export interface Answer {
  status?: number;
  // JSON; for GraphQL, what goes in `data`.
  body?: unknown;
  // Sent as is instead of body: a job's log.
  text?: string;
  headers?: Record<string, string>;
}

export interface Sent {
  // `GET /repos/…?…`, or `graphql <Operation>`.
  request: string;
  token: string;
  accept: string | null;
  body: Record<string, unknown> | null;
  variables: Record<string, unknown>;
}

export class RecordedGithub {
  readonly sent: Sent[] = [];
  private readonly answers: Array<{ request: string; answer: Answer; given: boolean }> = [];

  // `request` as Sent says it: `GET /repos/…` (with its query, if any) or
  // `graphql ChangesList`.
  on(request: string, answer: Answer = {}): this {
    this.answers.push({ request, answer, given: false });

    return this;
  }

  readonly fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    const isGraphql = url.pathname === '/graphql';
    const request = isGraphql ? `graphql ${operationOf(String(body?.query ?? ''))}` : `${init.method ?? 'GET'} ${url.pathname}${url.search}`;
    this.sent.push({
      request,
      token: (headers.get('authorization') ?? '').replace(/^Bearer /, ''),
      accept: headers.get('accept'),
      body: isGraphql ? null : body,
      variables: isGraphql ? ((body?.variables ?? {}) as Record<string, unknown>) : {},
    });

    const found = this.answers.find((a) => !a.given && a.request === request);
    if (!found) return Response.json({ message: `sin respuesta grabada para ${request}` }, { status: 501 });

    found.given = true;
    const { status = 200, body: data, text, headers: extra = {} } = found.answer;
    if (text !== undefined) return new Response(text, { status, headers: { 'content-type': 'text/plain', ...extra } });
    if (status === 204) return new Response(null, { status, headers: extra });

    return Response.json(isGraphql ? { data } : (data ?? {}), { status, headers: extra });
  };

  // The requests sent, as `request` says them.
  requests(): string[] {
    return this.sent.map((s) => s.request);
  }

  // What was sent for the request, the only time it was.
  one(request: string): Sent {
    const sent = this.sent.filter((s) => s.request === request);
    if (sent.length !== 1) throw new Error(`se mandó ${sent.length} veces ${request}`);

    return sent[0]!;
  }

  // Answers not given: the test expected requests that weren't sent.
  pending(): string[] {
    return this.answers.filter((a) => !a.given).map((a) => a.request);
  }

  // GithubCode with an app's token, and ana's for what she writes.
  code(): GithubCode {
    const client = (token: string) => new GithubClient({ token, baseUrl: API });

    return new GithubCode({
      connectionId: 'conn-github',
      client: client('token-de-la-app'),
      profile: 'app',
      identity: BOT,
      clientFor: async (as) => client(`token-de-${as.login}`),
    });
  }
}

// GithubIssues of REPO with an app's token, and ana's for what she writes;
// `people: false`, without people's tokens.
export function recordedIssues(opts: { people?: boolean } = {}): GithubIssues {
  const client = (token: string) => new GithubClient({ token, baseUrl: API });

  return new GithubIssues({
    connectionId: 'conn-github',
    client: client('token-de-la-app'),
    profile: 'app',
    identity: BOT,
    repos: [REPO],
    ...(opts.people === false ? {} : { clientFor: async (as: IdentityRef) => client(`token-de-${as.login}`) }),
  });
}

// An issue as GitHub's REST gives it.
export function restIssue(number: number, over: Record<string, unknown> = {}) {
  return {
    number,
    title: 'El carrito vacío no se ve',
    body: '',
    state: 'open',
    state_reason: null,
    labels: [],
    assignees: [],
    user: { id: 501, login: 'ana' },
    html_url: `https://github.com/${REPO}/issues/${number}`,
    created_at: '2026-11-30T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    ...over,
  };
}

// A pull request as GitHub's REST gives it.
export function restPull(number: number, over: Record<string, unknown> = {}) {
  return {
    number,
    node_id: `PR_kwDOAB${number}`,
    title: 'Agrega el carrito vacío',
    body: 'Closes #12',
    state: 'open',
    draft: false,
    merged: false,
    html_url: `https://github.com/${REPO}/pull/${number}`,
    user: { id: 9001, login: 'ronin[bot]' },
    head: { ref: 'ronin/12/carrito', sha: 'a'.repeat(40) },
    base: { ref: 'main', sha: 'b'.repeat(40) },
    ...over,
  };
}

// A pull request as GraphQL gives it with PULL_REQUEST_FIELDS.
export function pullNode(number: number, over: Record<string, unknown> = {}) {
  return {
    id: `PR_kwDOAB${number}`,
    number,
    title: 'Agrega el carrito vacío',
    body: 'Closes #12',
    url: `https://github.com/${REPO}/pull/${number}`,
    state: 'OPEN',
    isDraft: false,
    headRefName: 'ronin/12/carrito',
    headRefOid: 'a'.repeat(40),
    baseRefName: 'main',
    mergeable: 'MERGEABLE',
    reviewDecision: null,
    createdAt: '2026-11-30T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    changedFiles: 2,
    isCrossRepository: false,
    author: { login: 'ronin[bot]', databaseId: 9001 },
    autoMergeRequest: null,
    assignees: { nodes: [] },
    labels: { nodes: [] },
    latestReviews: { nodes: [] },
    commits: { nodes: [{ commit: { oid: 'a'.repeat(40), statusCheckRollup: null } }] },
    ...over,
  };
}
