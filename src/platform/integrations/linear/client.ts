import { countCall } from '../calls.js';
import { timedTracker } from '@platform/timing.js';
import { IntegrationError } from '../contract/errors.js';

// Linear's GraphQL API for the integration (#501, the plan of 16 Nov), with
// a connection's API key. Every operation has a name of its own, which is
// how the simulator (simulator.ts) answers it without parsing GraphQL. Its
// errors come out as the contract's:
// - a rate limit (429, or RATELIMITED): rate_limited, with the reset Linear
//   announces in x-ratelimit-requests-reset;
// - a key Linear doesn't take: unauthorized;
// - "Entity not found": not_found;
// - a 5xx, a timeout or the network: transient;
// - anything else: invalid.

export const LINEAR_ENDPOINT = 'https://api.linear.app/graphql';
const TIMEOUT_MS = 15_000;

export interface LinearReply {
  status: number;
  headers: { get(name: string): string | null };
  body: unknown;
}

// Sends one named operation; the real one posts it to Linear.
export type LinearTransport = (operation: string, query: string, variables: Record<string, unknown>) => Promise<LinearReply>;

export function fetchTransport(key: string, endpoint = LINEAR_ENDPOINT): LinearTransport {
  return async (operationName, query, variables) => {
    // Counted in the tick's and the request's measurement (#1049).
    return timedTracker('linear', operationName, async () => {
      countCall('linear');
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationName, query, variables }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
    });
  };
}

// Puts a file at the signed URL Linear gave for it (fileUpload): the real
// one with fetch. Returns the HTTP status.
export type LinearUpload = (url: string, headers: Record<string, string>, data: Uint8Array) => Promise<number>;

export const fetchUpload: LinearUpload = async (url, headers, data) => {
  const res = await fetch(url, { method: 'PUT', headers, body: new Blob([new Uint8Array(data)]), signal: AbortSignal.timeout(TIMEOUT_MS) });
  return res.status;
};

interface GraphqlError {
  message?: string;
  extensions?: { code?: string; type?: string };
}

export const PLAN_LIMIT = 'Linear llegó al límite de issues de su plan: archiva los issues cerrados o cambia de plan.';

export class LinearClient {
  constructor(
    private readonly transport: LinearTransport,
    private readonly uploader: LinearUpload = fetchUpload,
  ) {}

  // A file to the URL fileUpload signed; a refusal comes out as the
  // contract's error, as a request's does.
  async upload(url: string, headers: Record<string, string>, data: Uint8Array): Promise<void> {
    let status: number;
    try {
      status = await this.uploader(url, headers, data);
    } catch (error) {
      throw new IntegrationError('transient', `Linear no recibió el archivo: ${(error as Error).message}`, { cause: error });
    }
    if (status >= 500) throw new IntegrationError('transient', `Linear respondió ${status} al subir el archivo`);
    if (status >= 300) throw new IntegrationError('invalid', `Linear respondió ${status} al subir el archivo`);
  }

  async request<T>(operation: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
    let reply: LinearReply;
    try {
      reply = await this.transport(operation, query, variables);
    } catch (error) {
      throw new IntegrationError('transient', `Linear no respondió: ${(error as Error).message}`, { cause: error });
    }

    const body = (reply.body ?? {}) as { data?: T; errors?: GraphqlError[] };
    const first = body.errors?.[0];
    const code = first?.extensions?.code ?? '';
    const message = first?.message ?? `Linear respondió ${reply.status}`;

    if (reply.status === 429 || code === 'RATELIMITED') {
      const reset = Number(reply.headers.get('x-ratelimit-requests-reset'));
      throw new IntegrationError('rate_limited', `Linear: ${message}`, { resetAt: Number.isFinite(reset) && reset > 0 ? new Date(reset) : null });
    }
    if (reply.status === 401 || code === 'AUTHENTICATION_ERROR' || /authenticat/i.test(first?.extensions?.type ?? '')) {
      throw new IntegrationError('unauthorized', `Linear no reconoce la key: ${message}`);
    }
    if (/^Entity not found/i.test(message)) throw new IntegrationError('not_found', `Linear: ${message}`);
    // The free plan's cap on issues that aren't archived: nothing works again
    // until someone archives issues or changes the plan, so it isn't a
    // request to retry on every pass.
    if (/usage limit exceeded/i.test(message)) throw new IntegrationError('quota_exhausted', PLAN_LIMIT);
    if (reply.status >= 500) throw new IntegrationError('transient', `Linear respondió ${reply.status}: ${message}`);
    if (first || !body.data) throw new IntegrationError('invalid', `Linear: ${message}`);

    return body.data;
  }
}
