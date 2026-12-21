import { useQuery } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { queryClient } from '@apps/dashboard/src/shell/state.js';

// A spec's conversation (#772), as the dashboard reads and drives it: the
// issue's thread with ronin, asked for from Acciones, and what the team
// writes to it, with attachments.

type Read = InferResponseType<(typeof client.api.spec)[':id']['$get'], 200>;
export type SpecSession = Read['session'];
export type SpecMessage = Read['messages'][number];
// A prototype asked for in the conversation (#801).
export type SpecPrototype = Read['prototypes'][number];
// A change asked live to a prototype (#931), or ronin's answer to it.
export type SpecAsk = Read['asks'][number];
// The item's conversation: none until someone asks for its spec. Its last
// messages, and how many came before them, until someone asks for them all.
export type SpecConversation = { session: SpecSession | null; messages: SpecMessage[]; prototypes: SpecPrototype[]; asks: SpecAsk[]; earlier: number };

// What can be attached: what helps to talk over a spec, and what the agent can read (the API checks it too).
export const ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.pdf,.md,.txt,.csv,.json';
export const MAX_FILES = 5;
export const MAX_BYTES = 10 * 1024 * 1024;

export const specKey = (item: string) => ['spec', item];

// The routes also answer refusal()'s plain Response, which the client can't type.
const raw = <T>(p: Promise<unknown>) => p as Promise<T>;

// The items whose earlier messages someone asked to see, while the page lives.
const whole = new Set<string>();

export function showEarlier(item: string): Promise<void> {
  whole.add(item);

  return queryClient.refetchQueries({ queryKey: specKey(item) });
}

export function useSpec(item: string, enabled = true) {
  return useQuery({
    queryKey: specKey(item),
    queryFn: () => raw<SpecConversation>(ok(client.api.spec.$get({ query: { item, ...(whole.has(item) ? { all: '1' } : {}) } }))),
    enabled,
    // The bus says when it changes (shell/state.ts); this, in case a notice was lost.
    refetchInterval: (q) => (q.state.data?.session && q.state.data.session.status !== 'closed' ? 15_000 : false),
  });
}

// Whether ronin is on it: answering, or with messages to answer.
export function answering(messages: SpecMessage[]): boolean {
  return messages.some((m) => (m.author === 'ronin' ? m.status === 'working' : m.status === 'queued' || m.status === 'told' || m.status === 'taken'));
}

export async function startSpec(item: string, ask: { app?: string; text?: string }): Promise<SpecConversation> {
  const started = await post<SpecConversation>(
    '/api/spec',
    JSON.stringify({ item, ...(ask.app ? { app: ask.app } : {}), ...(ask.text ? { text: ask.text } : {}) }),
  );
  queryClient.setQueryData(specKey(item), started);

  return started;
}

// The routes without a validator (they take multipart too): by hand, with the API's explanation when it refuses.
async function post<T>(path: string, body: string | FormData): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}) };
  const response = await fetch(path, { method: 'POST', headers, body });
  const out = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok) throw new ApiError(out?.error ?? 'No se pudo. Vuelve a intentarlo.', response.status, out);

  return out as T;
}

// A message, with its files: multipart when it has them.
export async function sendSpecMessage(id: string, text: string, files: File[]): Promise<void> {
  const body = new FormData();
  if (text) body.append('text', text);
  for (const f of files) body.append('files', f);
  await post(`/api/spec/${encodeURIComponent(id)}/messages`, body);
}

// Asks for its pull request: ronin checks the spec first, and opens it if nothing is left to decide.
export async function requestSpecPr(id: string): Promise<void> {
  await post(`/api/spec/${encodeURIComponent(id)}/pr`, '{}');
}

// Approves one of the specs git (#1141): it stays as it is, and its work starts.
export async function approveSpec(id: string): Promise<void> {
  await post(`/api/spec/${encodeURIComponent(id)}/approve`, '{}');
}

// What the head of a spec's issue asks for (#1086, #1141), and what's said once it's done.
export async function askOfSpecHead(opens: 'spec-pr' | 'spec-approve', id: string, pr: string): Promise<string> {
  if (opens === 'spec-approve') {
    await approveSpec(id);

    return 'Listo: el spec quedó aprobado. ronin arma sus partes y empieza la primera.';
  }
  await requestSpecPr(id);

  return `Listo: ronin revisa el spec y abre el ${pr}. Si algo pide una decisión, te lo pregunta en el chat.`;
}

// Stops the answer under way (#931): what it wrote stays, and the spec goes on.
export async function interruptSpec(id: string): Promise<void> {
  await post(`/api/spec/${encodeURIComponent(id)}/interrupt`, '{}');
}

// Why these files can't go, before sending: the same rules as the API's.
export function attachRefusal(files: File[]): string | null {
  if (files.length > MAX_FILES) return `Se adjuntan hasta ${MAX_FILES} archivos por mensaje.`;
  const accepted = ACCEPT.split(',');
  for (const f of files) {
    const ext = f.name.includes('.') ? f.name.slice(f.name.lastIndexOf('.')).toLowerCase() : '';
    if (!accepted.includes(ext)) return `«${f.name}» no se puede adjuntar: se aceptan imágenes, PDF, texto, Markdown, CSV o JSON.`;
    if (f.size > MAX_BYTES) return `«${f.name}» pesa más de 10 MB.`;
  }

  return null;
}

export const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

// Every conversation open on the page reads itself again: the bus said one changed.
export function specChanged(): void {
  void queryClient.invalidateQueries({ queryKey: ['spec'] });
}

export type SpecFiles = InferResponseType<(typeof client.api.spec)[':id']['files']['$get'], 200>;
export const specFilesKey = (id: string) => ['spec-files', id];

// The draft with its patches (Archivos), read again when the conversation changes.
export function useSpecFiles(id: string | undefined) {
  return useQuery({
    queryKey: specFilesKey(id ?? ''),
    queryFn: () => raw<SpecFiles>(ok(client.api.spec[':id'].files.$get({ param: { id: id! } }))),
    enabled: Boolean(id),
  });
}

// The answer of ronin's that changed the draft last: what Archivos marks.
export function lastAnswerN(messages: SpecMessage[]): number | null {
  return messages.findLast((m) => m.author === 'ronin' && m.status === 'done' && m.changed.length > 0)?.n ?? null;
}

// Its versions in the specs git (#1141), the newest first: each answer that
// changed it. Under its files' key, so a new answer reads them again.
export type SpecVersion = InferResponseType<(typeof client.api.spec)[':id']['history']['$get'], 200>['versions'][number];

export function useSpecVersions(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [...specFilesKey(id ?? ''), 'history'],
    queryFn: async () => (await raw<{ versions: SpecVersion[] }>(ok(client.api.spec[':id'].history.$get({ param: { id: id! } })))).versions,
    enabled: Boolean(id) && enabled,
  });
}

// What one version changed: a commit never changes.
export function useSpecVersionFiles(id: string, sha: string | null) {
  return useQuery({
    queryKey: ['spec-version', id, sha],
    queryFn: async () =>
      (
        await raw<{ files: Array<{ path: string; status: string; additions: number; deletions: number; patch: string }> }>(
          ok(client.api.spec[':id'].history[':sha'].$get({ param: { id, sha: sha! } })),
        )
      ).files,
    enabled: Boolean(sha),
    staleTime: Infinity,
  });
}
