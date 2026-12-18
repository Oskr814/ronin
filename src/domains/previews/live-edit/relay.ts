import type { Relay } from './proxy.js';

// The chat over a preview (#752) is the conversation of the issue and its PR
// (#1084): this process asks the dashboard's API for it
// (apps/api/http/live-relay.ts), with its key and who entered, and the API
// answers as it does in the dashboard. It used to be the PR companion's own
// chat (#898, part 6b); what it asked then is still in pr_changes, which
// Archivos shows.

const TIMEOUT_MS = 30_000;

export const RELAY_KEY = 'x-ronin-relay';
export const RELAY_LOGIN = 'x-ronin-relay-login';

export function apiRelay(opts: { api: string; session: string; key: string }): Relay {
  const base = `${opts.api.replace(/\/$/, '')}/api/live-relay/${encodeURIComponent(opts.session)}/`;

  return async ({ method, path, body, login }) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { [RELAY_KEY]: opts.key, [RELAY_LOGIN]: login, ...(body !== null ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== null ? { body } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    return { status: res.status, type: res.headers.get('content-type') ?? '', body: await res.text() };
  };
}
