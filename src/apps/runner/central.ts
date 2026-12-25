import {
  PROTOCOL,
  type CallAnswer,
  type Joined,
  type MachineState,
  type RemoteCall,
  type RemoteEvent,
  type RemoteRun,
  type RunEnd,
  type RunnerOrders,
} from '@platform/runners/protocol.js';
import type { Credential } from './credential.js';

// The calls to the central node (#1340, platform/runners/protocol.ts).

const TIMEOUT_MS = 10_000;
// One that carries a run's files.
const FILES_TIMEOUT_MS = 60_000;

export class CentralError extends Error {
  constructor(
    message: string,
    readonly status: number,
    // The central node's, when the two no longer understand each other.
    readonly version?: string,
  ) {
    super(message);
  }
}

async function post<T>(url: string, path: string, body: unknown, secret?: string, timeoutMs = TIMEOUT_MS): Promise<T> {
  const res = await fetch(`${url}/api/runners/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
    body: JSON.stringify(body),
    // The credential goes only where it was given.
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const answer = (await res.json().catch(() => null)) as (T & { error?: string; version?: string }) | null;
  if (!res.ok || !answer) throw new CentralError(answer?.error ?? `El nodo central respondió ${res.status}.`, res.status, answer?.version);

  return answer;
}

export const join = (url: string, code: string, machine: MachineState) => post<Joined>(url, 'join', { code, protocol: PROTOCOL, machine });
export const beat = ({ url, secret }: Credential, machine: MachineState) => post<RunnerOrders>(url, 'beat', { protocol: PROTOCOL, machine }, secret);
export const pause = ({ url, secret }: Credential, paused: boolean) => post<RunnerOrders>(url, 'pause', { paused }, secret);

export const claim = async ({ url, secret }: Credential) =>
  (await post<{ run: RemoteRun | null }>(url, 'claim', { protocol: PROTOCOL }, secret, FILES_TIMEOUT_MS)).run;
export const sendEvents = ({ url, secret }: Credential, id: string, events: RemoteEvent[]) =>
  post<{ cancel: boolean }>(url, `runs/${id}/events`, { events }, secret);
export const endRun = ({ url, secret }: Credential, id: string, end: RunEnd) => post<object>(url, `runs/${id}/end`, end, secret, FILES_TIMEOUT_MS);
export const sendCall = ({ url, secret }: Credential, id: string, call: RemoteCall) => post<object>(url, `runs/${id}/calls`, call, secret, FILES_TIMEOUT_MS);
export const callAnswer = async ({ url, secret }: Credential, id: string, call: string) =>
  (await post<{ answer: CallAnswer | null }>(url, `runs/${id}/calls/${call}`, {}, secret)).answer;
