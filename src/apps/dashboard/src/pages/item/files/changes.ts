import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import type { ChangesView, PrChange } from '@domains/review/companion/types.js';
import { itemParam } from '../model.js';

// The changes asked of a PR's companion (#898, part 6): each one a commit in
// the PR's workshop, which the preview shows, not pushed until its owner
// sends them. One person at a time asks for them.

export type { ChangesView, PrChange };

export const prChangesKey = (key: string) => ['pr-changes', key];

const WAITING_MS = 4_000;

export const changeGoing = (c: PrChange) => c.status === 'pending' || c.status === 'working';

const busy = (v: ChangesView | undefined) =>
  Boolean(v && ((v.changes ?? []).some(changeGoing) || (v.actions ?? []).some((a) => a.status === 'pending' || a.status === 'running')));

export function usePrChanges(key: string, shown: boolean) {
  return useQuery({
    queryKey: prChangesKey(key),
    queryFn: async () => (await ok(client.api.items[':id'].changes.$get({ param: itemParam(key) }))) as ChangesView,
    enabled: shown,
    staleTime: 30_000,
    refetchInterval: (q) => (busy(q.state.data) ? WAITING_MS : false),
  });
}

export interface ChangeAt {
  headSha: string;
  path?: string | null;
  from?: number | null;
  to?: number | null;
  quote?: string;
  // The change ronin offered in that question's thread: the server takes it from there.
  questionId?: string;
}

// Asks for a change: it shows at once, waiting for ronin.
export function useAskChange(key: string) {
  const qc = useQueryClient();

  return async (at: ChangeAt, request: string): Promise<void> => {
    await ok(client.api.items[':id'].changes.$post({ param: itemParam(key), json: { ...at, request } }));
    await qc.invalidateQueries({ queryKey: prChangesKey(key) });
  };
}

export type ChangeAction = { action: 'send'; message: string; squash: boolean } | { action: 'discard' } | { action: 'undo' };

export function useChangeAction(key: string) {
  const qc = useQueryClient();

  return async (action: ChangeAction): Promise<void> => {
    await ok(client.api.items[':id'].changes.actions.$post({ param: itemParam(key), json: action }));
    await qc.invalidateQueries({ queryKey: prChangesKey(key) });
  };
}

// The changes of the current round: since the last one sent, discarded or
// kept apart, those asked after it.
export function currentRound(v: ChangesView | undefined): PrChange[] {
  if (!v?.changes) return [];

  const closed = ['sent', 'discarded', 'kept'];
  let from = 0;
  v.changes.forEach((c, i) => {
    if (closed.includes(c.status)) from = i + 1;
  });

  return v.changes.slice(from);
}

// The commit message sending them as one proposes: the subjects, the first
// as the title when there's one change, a list under a title otherwise.
export function proposedMessage(done: PrChange[]): string {
  const subjects = done.map((c) => c.subject ?? c.request.split('\n')[0]!);
  if (subjects.length === 1) return subjects[0]!;

  return `Cambios pedidos desde el tablero\n\n${subjects.map((s) => `- ${s}`).join('\n')}`;
}
