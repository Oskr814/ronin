import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import type { Category, Finding, FindingKind, PresentedFile, Presentation, PresentationRow, Suggested } from '@domains/review/present/types.js';
import { itemParam } from '../model.js';

// A PR presented by ronin (#479), light since #898 part 3: the summary, the
// files by category with the trivial ones folded, the findings and the
// questions to ask its companion, above the diffs of Archivos.

export type { Finding, PresentedFile, Presentation, PresentationRow, Suggested };

export const presentationKey = (key: string) => ['item-presentation', key];

// While it's being made, read again every so often: the live stream says
// when it's done, this is for a dashboard without it.
const MAKING_MS = 4_000;

export interface PresentationRead {
  headSha: string;
  presentation: PresentationRow | null;
}

export function usePresentation(key: string, shown: boolean) {
  return useQuery({
    queryKey: presentationKey(key),
    queryFn: () => ok(client.api.items[':id'].files.presentation.$get({ param: itemParam(key) })) as Promise<PresentationRead>,
    enabled: shown,
    staleTime: 30_000,
    refetchInterval: (q) => (making(q.state.data?.presentation) ? MAKING_MS : false),
  });
}

export const making = (p: PresentationRow | null | undefined) => p?.status === 'pending' || p?.status === 'running';

// Asks for the head's; `again`: made over, even if there's one.
export function useAskPresentation(key: string) {
  const qc = useQueryClient();

  return async (again = false) => {
    const { presentation } = (await ok(client.api.items[':id'].files.presentation.$post({ param: itemParam(key), json: { again } }))) as {
      presentation: PresentationRow;
    };
    qc.setQueryData<PresentationRead>(presentationKey(key), (old) => old && { ...old, presentation });

    return presentation;
  };
}

// The names the tablero gives each category, in the presentation's order.
export const CATEGORY_NAME: Record<Category, string> = {
  data: 'Datos y tipos',
  logic: 'Lógica',
  api: 'API',
  ui: 'Interfaz',
  config: 'Configuración',
  tests: 'Tests',
  docs: 'Documentación',
  other: 'Lo demás',
};

export const KIND_NAME: Record<FindingKind, string> = {
  bug: 'Posible error',
  risk: 'Riesgo',
  behavior: 'Cambio de comportamiento',
  decision: 'Decisión',
  assumption: 'Supuesto',
  shortcut: 'Atajo',
  covered: 'Abordado',
};

// The files that aren't trivial, by category, in order; and the trivial ones apart.
export function grouped(files: PresentedFile[]): { groups: Array<{ category: Category; files: PresentedFile[] }>; trivial: PresentedFile[] } {
  const groups: Array<{ category: Category; files: PresentedFile[] }> = [];
  for (const f of files) {
    if (f.trivial) continue;

    const last = groups.at(-1);
    if (last?.category === f.category) last.files.push(f);
    else groups.push({ category: f.category, files: [f] });
  }

  return { groups, trivial: files.filter((f) => f.trivial) };
}

// Where some lines are, as the presentation says it: `orders.ts:12–14`.
export function whereOf(at: { path: string; from?: number; to?: number; old?: boolean }): string {
  const name = at.path.split('/').pop() ?? at.path;
  if (at.from === undefined) return name;

  return `${name}:${at.from}${at.to !== undefined && at.to !== at.from ? `–${at.to}` : ''}${at.old ? ' (antes)' : ''}`;
}
