import { hc, type InferResponseType } from 'hono/client';
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError, jsonFetch, ok } from '@ui/api-client.js';
import type { AskerApi } from '@apps/api/asker.js';
import { CLOSED } from './model.js';
import { showLogin } from '@apps/dashboard/src/shell/state/api.js';

// The API of whoever has the role Pedidos (#1467), typed from its routes
// (apps/api/asker.ts): only their requests and Novedades.

const api = hc<AskerApi>('/', { fetch: jsonFetch }).api.portal;
export const client = api;

export type Me = InferResponseType<typeof api.me.$get, 200>;
export type AskApp = Me['apps'][number];
export type Row = InferResponseType<typeof api.requests.$get, 200>[number];
export type Detail = InferResponseType<(typeof api.requests)[':n']['$get'], 200>;
export type AskMessage = Detail['messages'][number];
export type Change = InferResponseType<typeof api.updates.$get, 200>['changes'][number];

export const ME_KEY = ['asks', 'me'];
export const LIST_KEY = ['asks', 'list'];
export const UPDATES_KEY = ['asks', 'updates'];
export const REQUESTS_KEY = ['asks', 'request'];
export const requestKey = (n: number) => [...REQUESTS_KEY, n];
export const params = (n: number) => ({ param: { n: String(n) } });

const LIST_MS = 15_000;
// Something in it is being worked: soon it isn't, and another can start.
const LIST_WORKING_MS = 5000;
const WORKING_MS = 2000;
const TEAM_MS = 15_000;
// It waits for them, who may answer in another tab or on their phone.
const WAITING_MS = 15_000;
// Its prototype may be changing in another tab, live.
const SHOWN_MS = 5000;
// Something goes on by itself, asked again every few seconds; and the team
// has it, and may write.
export const WORKING = ['thinking', 'minor', 'reproducing'];
const TEAM = ['awaiting-dev', 'approved', 'fixing', 'big'];

// The session ended: back to the login. True when that was it.
export function ended(error: unknown): boolean {
  if (!(error instanceof ApiError && error.status === 401)) return false;
  showLogin(error);

  return true;
}

function useEnded(error: unknown) {
  useEffect(() => {
    if (error) ended(error);
  }, [error]);
}

export function useMe() {
  const query = useQuery({ queryKey: ME_KEY, queryFn: () => ok(api.me.$get()) });
  useEnded(query.error);

  return query.data;
}

export function useRequests() {
  const query = useQuery({
    queryKey: LIST_KEY,
    queryFn: () => ok(api.requests.$get()),
    refetchInterval: (q) => (q.state.data?.some((r) => WORKING.includes(r.status)) ? LIST_WORKING_MS : LIST_MS),
  });
  useEnded(query.error);

  return query;
}

export function useRequest(n: number | null) {
  const query = useQuery({
    queryKey: requestKey(n ?? 0),
    queryFn: () => ok(api.requests[':n'].$get(params(n!))),
    enabled: n !== null,
    refetchInterval: (q) => {
      const status = q.state.data?.status;
      if (!status) return false;

      if (status === 'proposed' && q.state.data?.prototype) return q.state.data.changing ? WORKING_MS : SHOWN_MS;

      return WORKING.includes(status) ? WORKING_MS : TEAM.includes(status) ? TEAM_MS : CLOSED.includes(status) && status !== 'answered' ? false : WAITING_MS;
    },
  });
  useEnded(query.error);

  return query;
}
