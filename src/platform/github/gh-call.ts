import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from '../config/config.js';
import { signature, withSignature } from '../integrations/contract/signature.js';
import { activeRepo } from '../agents/repo-context.js';
import { githubCaller, timedGithub } from '../timing.js';
import { forgetGithubMemo, ghWrites } from './run-memo.js';
import { apiRequestOf, callGithubApi, GithubApiError } from './gh-api.js';
import { noteGhRateLimit, PRIMARY_RATE_LIMIT_RE } from './rate-limit.js';
import { install } from '@platform/config/reach.js';

export const execFileAsync = promisify(execFile);

const GH_MAX_BUFFER = 64 * 1024 * 1024;

// All gh invocations use execFile with an argv array (never a shell string) so
// issue/PR titles and bodies coming from spec content can't be interpreted as
// shell syntax. GH_TOKEN is set explicitly per-call from the dedicated
// `ronin` account's PAT rather than relying on `gh auth login` state on the
// host, so every issue/PR is authored by that account regardless of who
// else is logged into `gh` there.
export async function gh(args: string[]): Promise<string> {
  try {
    const { stdout } = await timedGithub(() =>
      execFileAsync('gh', [...args, '--repo', activeRepo().productRepo], {
        env: { ...process.env, GH_TOKEN: config.githubToken },
        // Lists with bodies grow past the 1 MB default: every ronin:portal issue
        // of a busy repo (listIssuesWithLabel) already does.
        maxBuffer: GH_MAX_BUFFER,
      }),
    );
    return stdout;
  } catch (error) {
    // The rate limit, without headers to read: into the quota registry (#508).
    await noteGhRateLimit(config.githubToken, error);
    throw error;
  } finally {
    // What the run read before a write may no longer hold (run-memo.ts).
    if (ghWrites(args)) forgetGithubMemo();
  }
}

// `gh api` has no --repo/-R flag at all (unlike `gh pr`/`gh issue`), so it
// can't go through gh() above: it would fail outright with "unknown flag:
// --repo". It resolves the {owner}/{repo} placeholders from the current
// directory's git remote or $GH_REPO — and the supervisor's cwd is ronin's
// own checkout, not PRODUCT_REPO_PATH, so those placeholders would target the
// wrong repo anyway. Every caller therefore spells out
// `repos/${activeRepo().productRepo}/...` literally instead.
// Sent with fetch when gh-api.ts understands the arguments (#370), which is
// every call in these modules; through gh otherwise.
export async function ghApi(args: string[]): Promise<string> {
  const operation = githubCaller();
  try {
    const request = apiRequestOf(args);
    if (request) return (await callGithubApi(request, config.githubToken, operation)).text;
    const { stdout } = await timedGithub(
      () =>
        execFileAsync('gh', args, {
          env: { ...process.env, GH_TOKEN: config.githubToken },
          // A big PR's files with their patches (getPrFiles) are well over the 1 MB default.
          maxBuffer: GH_MAX_BUFFER,
        }),
      operation,
    ).catch(async (error: unknown) => {
      await noteGhRateLimit(config.githubToken, error);
      throw error;
    });
    return stdout;
  } finally {
    if (ghWrites(args)) forgetGithubMemo();
  }
}

// Every page of a REST list, in one array: what `gh api --paginate` was.
// Each page is a call of its own.
export async function ghApiPages<T>(path: string): Promise<T[]> {
  const operation = githubCaller();
  const items: T[] = [];
  let next: string | null = `/${path}`;
  while (next) {
    const page = await callGithubApi({ method: 'GET', path: next, headers: {} }, config.githubToken, operation);
    items.push(...(JSON.parse(page.text) as T[]));
    next = page.next;
  }
  return items;
}

// A GraphQL query with its variables, for callers that name the repo
// themselves (metrics/, #222). Strings go with -f and numbers with -F, so
// `first: Int` stays a number.

// What ronin writes here as an account that is also a person's (personal
// mode, #503) carries the visible signature, as what the outbox sends
// (docs/INTEGRATIONS.md §5): comments, replies, reviews, the body of a PR
// it opens or edits, an issue it opens. There every write is the dev's
// asking. A person's own words from the dashboard (github-as-user.ts) don't.
export function signed(body: string): string {
  if (!install().ownAccount) return body;

  return withSignature(body, signature({ login: config.githubLogin, name: config.githubLogin }));
}

export async function ghGraphql<T>(query: string, variables: Record<string, string | number | undefined>): Promise<T> {
  const args = ['api', 'graphql', '-f', `query=${query}`];
  for (const [name, value] of Object.entries(variables)) {
    if (value === undefined) continue;
    args.push(typeof value === 'number' ? '-F' : '-f', `${name}=${value}`);
  }
  return JSON.parse(await ghApi(args)) as T;
}

// A failure of `gh` that a later retry fixes on its own: GitHub answering
// 5xx, 429 or 499, its rate limits (the secondary one, and the primary one
// once the hour resets, #508), or the network between here and GitHub.
// Never a reason to block on a human — Contoso/contoso#350 was blocked by
// one `HTTP 500: 500 Internal Server Error (https://api.github.com/graphql)`.
const TRANSIENT_GH_RE =
  /HTTP (5\d\d|429|499)\b|secondary rate limit|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|i\/o timeout|TLS handshake timeout|connection reset|unexpected EOF|could not resolve host|Bad Gateway|Service Unavailable|Gateway Timeout/i;

export function isTransientGhError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (error instanceof GithubApiError || /Command failed: gh\b/.test(message)) && (TRANSIENT_GH_RE.test(message) || PRIMARY_RATE_LIMIT_RE.test(message));
}
