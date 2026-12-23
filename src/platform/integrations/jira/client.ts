import { countCall } from '../calls.js';
import { jiraOperation, timedTracker } from '@platform/timing.js';
import { IntegrationError } from '../contract/errors.js';

// JIRA Cloud's REST API (v3) for the integration (#501), with a person's
// e-mail and API token. Its errors come out as the contract's:
// - 429: rate_limited, with the reset JIRA announces (X-RateLimit-Reset, or
//   Retry-After in seconds);
// - 401: unauthorized; 403: forbidden; 404: not_found; 409: conflict;
// - a 5xx, a timeout or the network: transient;
// - any other 4xx: invalid, with JIRA's messages.

const TIMEOUT_MS = 15_000;

export interface JiraReply {
  status: number;
  headers: { get(name: string): string | null };
  body: unknown;
}

// Sends one request to the site; `path` starts with /rest/.
export type JiraTransport = (method: string, path: string, body?: unknown) => Promise<JiraReply>;

export interface JiraCredential {
  // https://<site>.atlassian.net
  site: string;
  email: string;
  token: string;
}

export function siteOf(site: string): string {
  return site.trim().replace(/\/+$/, '');
}

export function fetchTransport({ site, email, token }: JiraCredential): JiraTransport {
  const auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;

  return async (method, path, body) => {
    // Counted in the tick's and the request's measurement (#1049).
    const { res, text } = await timedTracker('jira', jiraOperation(method, path), async () => {
      countCall('jira');
      const res = await fetch(`${siteOf(site)}${path}`, {
        method,
        headers: { Authorization: auth, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      return { res, text: await res.text() };
    });
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }

    return { status: res.status, headers: res.headers, body: parsed };
  };
}

function messageOf(body: unknown, status: number): string {
  const b = (body ?? {}) as { errorMessages?: string[]; errors?: Record<string, string>; message?: string };
  const all = [...(b.errorMessages ?? []), ...Object.entries(b.errors ?? {}).map(([field, text]) => `${field}: ${text}`)];
  if (b.message) all.push(b.message);

  return all.length ? all.join('; ') : `JIRA respondió ${status}`;
}

function resetOf(reply: JiraReply, now: () => Date): Date | null {
  const at = reply.headers.get('x-ratelimit-reset');
  if (at && Number.isFinite(Date.parse(at))) return new Date(at);

  const seconds = Number(reply.headers.get('retry-after'));
  if (Number.isFinite(seconds) && seconds > 0) return new Date(now().getTime() + seconds * 1000);

  return null;
}

export class JiraClient {
  constructor(
    private readonly transport: JiraTransport,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let reply: JiraReply;
    try {
      reply = await this.transport(method, path, body);
    } catch (error) {
      throw new IntegrationError('transient', `JIRA no respondió: ${(error as Error).message}`, { cause: error });
    }

    const { status } = reply;
    if (status < 300) return reply.body as T;

    const message = `JIRA: ${messageOf(reply.body, status)}`;
    if (status === 429) throw new IntegrationError('rate_limited', message, { resetAt: resetOf(reply, this.now) });
    if (status === 401) throw new IntegrationError('unauthorized', `JIRA no reconoce el correo y el token: ${messageOf(reply.body, status)}`);
    if (status === 403) throw new IntegrationError('forbidden', message);
    if (status === 404) throw new IntegrationError('not_found', message);
    if (status === 409) throw new IntegrationError('conflict', message);
    if (status >= 500) throw new IntegrationError('transient', message);

    throw new IntegrationError('invalid', message);
  }
}
