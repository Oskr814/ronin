import { config } from '@platform/config/config.js';
import { countCall } from '../calls.js';
import { timedGithub } from '@platform/timing.js';
import { noteRateLimit, readRateLimit } from './rate-limit.js';

// GitHub's REST API for what isn't a connection's client yet (#235, stage 1):
// checking a token (Mis cuentas, Ajustes) and minting the agents' read token
// (read-token.ts). Its headers, a timeout, and the time it takes counted as
// Server-Timing's github. What an answer means (a 401, a 404) is each
// caller's to say. A connection's calls go through its client (client.ts).

const TIMEOUT_MS = 15_000;

export interface GithubRequest {
  // A token, sent as Bearer; or the whole Authorization header (Basic).
  token?: string;
  authorization?: string;
  method?: string;
  body?: unknown;
}

// `path`: from the API's root, like /repos/<owner>/<name>. The rate limit
// each answer tells goes to the quota registry (rate-limit.ts, #508).
export async function githubFetch(path: string, req: GithubRequest = {}): Promise<Response> {
  const authorization = req.authorization ?? (req.token ? `Bearer ${req.token}` : undefined);
  const response = await timedGithub(() =>
    fetch(`${config.githubApiUrl}${path}`, {
      method: req.method ?? 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'ronin-dashboard',
        ...(authorization ? { Authorization: authorization } : {}),
        ...(req.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }),
  );
  countCall('github', response.status === 304);
  const reading = readRateLimit(response.headers, response.status);
  if (reading?.exhausted) await noteRateLimit(req.token, reading);
  else void noteRateLimit(req.token, reading);
  return response;
}

// "owner/name" in its two parts.
export function parseRepo(repo: string): { owner: string; name: string } {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, name };
}
