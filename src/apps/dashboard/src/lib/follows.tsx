import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { queryClient, toast } from '@apps/dashboard/src/shell/state.js';

// What the person follows to see to it later: an issue, a PR or a portal
// request, in their own list atop the sidebar (Siguiendo). Following and
// unfollowing show at once; a failure puts it back as it was.

export type Follow = { item: string; kind: 'issue' | 'pr' | 'request'; repo: string; title: string; at: string };

export const FOLLOWS_KEY = ['follows'];

const read = () => ok(client.api.follows.$get()).then((d) => d.follows as Follow[]);

export function useFollows(): Follow[] {
  return useQuery({ queryKey: FOLLOWS_KEY, queryFn: read, staleTime: 60_000 }).data ?? [];
}

// A portal request's id in the list.
export const requestFollowId = (n: number) => `P-${n}`;

async function change(next: (list: Follow[]) => Follow[], send: () => Promise<unknown>, failed: string) {
  const before = queryClient.getQueryData<Follow[]>(FOLLOWS_KEY) ?? [];
  queryClient.setQueryData(FOLLOWS_KEY, next(before));
  try {
    await send();
  } catch (error) {
    queryClient.setQueryData(FOLLOWS_KEY, before);
    toast(`${failed} ${error instanceof Error ? error.message : ''}`.trim());
  }
}

export function followIt(entry: Omit<Follow, 'at'>) {
  return change(
    (list) => [{ ...entry, at: new Date().toISOString() }, ...list.filter((f) => f.item !== entry.item)],
    () => ok(client.api.follows.$put({ json: entry })),
    'No se pudo seguir.',
  );
}

export function unfollowIt(item: string) {
  return change(
    (list) => list.filter((f) => f.item !== item),
    () => ok(client.api.follows[':item'].$delete({ param: { item: encodeURIComponent(item) } })),
    'No se pudo dejar de seguir.',
  );
}

// The button on an item's or a request's page: on an item's, only its icon,
// after the breadcrumb.
export function FollowButton({ entry, iconOnly = false }: { entry: Omit<Follow, 'at'>; iconOnly?: boolean }) {
  const follows = useFollows();
  const on = follows.some((f) => f.item === entry.item);
  const label = on ? 'Siguiendo' : 'Seguir';
  return (
    <button
      className={`${iconOnly ? 'follow-icon' : 'chip plain follow'}${on ? ' on' : ''}`}
      aria-pressed={on}
      aria-label={iconOnly ? label : undefined}
      title={
        on ? 'Está en Siguiendo, arriba en la barra lateral. Clic para dejar de seguirlo.' : 'Seguir: guardarlo en Siguiendo, para volver a verlo más tarde'
      }
      onClick={() => void (on ? unfollowIt(entry.item) : followIt(entry))}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 4h12v16l-6-4-6 4z" />
      </svg>
      {iconOnly ? null : label}
    </button>
  );
}
