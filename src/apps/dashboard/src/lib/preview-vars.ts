import { useQuery } from '@tanstack/react-query';
import type { InferResponseType } from 'hono/client';
import { client, ok } from '@apps/dashboard/src/api.js';
import { queryClient } from '@apps/dashboard/src/shell/state.js';

// The variables of a PR's preview (#1162). What's read has their names;
// the values go out in changeVars and are kept nowhere on the page: not in
// the cache, nor in what a dialog comes back with.

export type PreviewVars = InferResponseType<(typeof client.api.items)[':id']['preview-vars']['$get'], 200>;

export interface VarRow {
  key: number;
  name: string;
  value: string;
}

// What's written and not saved yet: new or replaced ones, and those to remove.
export interface VarsDraft {
  rows: VarRow[];
  remove: string[];
}

export const NO_DRAFT: VarsDraft = { rows: [], remove: [] };

let lastKey = 0;
export const newRow = (name = ''): VarRow => ({ key: ++lastKey, name, value: '' });

const written = (draft: VarsDraft) => draft.rows.filter((row) => row.name.trim() || row.value);

export const hasDraft = (draft: VarsDraft) => written(draft).length > 0 || draft.remove.length > 0;

// Why it can't be saved as it is, if it can't.
export function draftProblem(draft: VarsDraft): string | null {
  const rows = written(draft);
  if (rows.some((row) => !row.name.trim())) return 'Falta el nombre de una variable.';

  const empty = rows.find((row) => !row.value);
  if (empty) return `Falta el valor de ${empty.name.trim()}.`;

  const names = rows.map((row) => row.name.trim());
  const twice = names.find((name, i) => names.indexOf(name) !== i);

  return twice ? `${twice} está dos veces.` : null;
}

const varsKey = (item: string) => ['preview-vars', item];

export const usePreviewVars = (item: string) =>
  useQuery({
    queryKey: varsKey(item),
    queryFn: async () => (await ok(client.api.items[':id']['preview-vars'].$get({ param: { id: encodeURIComponent(item) } }))) as PreviewVars,
    staleTime: 30_000,
  });

// `restart`: false when the preview is to be brought up right after, with them.
export async function changeVars(item: string, draft: VarsDraft, { restart = true } = {}): Promise<{ restarting: boolean }> {
  const set = written(draft).map((row) => ({ name: row.name.trim(), value: row.value }));
  const done = (await ok(
    client.api.items[':id']['preview-vars'].$post({ param: { id: encodeURIComponent(item) }, json: { set, remove: draft.remove, restart } }),
  )) as { restarting: boolean };
  void queryClient.invalidateQueries({ queryKey: varsKey(item) });

  return done;
}
