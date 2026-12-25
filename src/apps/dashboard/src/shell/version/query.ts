import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { queryClient, S } from '../state.js';

// The version that runs and the newer ones (#1357), for admins: who can
// update it. The server asks GitHub once a day.

const load = () => ok(client.api.version.$get());
const KEY = ['version'];
const HOUR = 60 * 60_000;

export type VersionData = Awaited<ReturnType<typeof load>>;
export type Release = VersionData['pending'][number];
export type Update = NonNullable<VersionData['update']>;

// From this many on, the notice says it with another color.
const MANY = 5;

// A failed one is said until there's another version, or it's installed.
function shown(data: VersionData | undefined): Update | null {
  const update = data?.update;
  if (!update || update.state === 'canceled') return null;
  if (update.state !== 'failed') return update;

  const matters = update.version === data.pending[0]?.version || (update.reason === 'runner' && update.version === data.installed);

  return matters ? update : null;
}

const options = () => ({ queryKey: KEY, queryFn: load, enabled: Boolean(S.snap?.access?.admin), staleTime: HOUR });

export function useVersion() {
  const { data } = useQuery(options());
  const pending = data?.pending ?? [];
  const update = shown(data);
  const next = pending[0]?.version ?? null;
  const kind: 'new' | 'going' | 'failed' | null = update?.state === 'going' || update?.state === 'failed' ? update.state : next ? 'new' : null;

  return { data, pending, next, update, kind, many: kind === 'new' && pending.length >= MANY };
}

// Asked for again while an update goes, also while the server is down
// halfway through it: from one place only, the status bar.
export function useVersionPolling(): void {
  const every = (data: VersionData | undefined) => (data?.update?.state === 'going' ? 1_000 : data?.oneClick ? 60_000 : HOUR);
  useQuery({ ...options(), refetchInterval: (query) => every(query.state.data) });
}

const put = async (sent: Promise<VersionData>) => {
  const data = await sent;
  queryClient.setQueryData(KEY, data);

  return data;
};

export const checkVersion = () => put(ok(client.api.version.check.$post()));
export const startUpdate = (version: string) => put(ok(client.api.version.update.$post({ json: { version } })));
export const cancelUpdate = () => put(ok(client.api.version.cancel.$post()));

// Told at once, whatever the server takes to write it down.
export function versionSeen(version: string): void {
  queryClient.setQueryData<VersionData>(KEY, (data) => data && { ...data, seen: version });
  void put(ok(client.api.version.seen.$post({ json: { version } }))).catch(() => {});
}

const DAY = 24 * HOUR;

// «hoy», «ayer», «hace 20 días»: by the calendar, not by the hours.
export function daysAgo(iso: string, now = new Date()): string {
  const at = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = Math.round((at(now) - at(new Date(iso))) / DAY);
  if (days <= 0) return 'hoy';

  return days === 1 ? 'ayer' : `hace ${days} días`;
}

// The day in a version's name (v2026.12.24-1), at noon: no time zone moves it.
export const dayOf = (version: string) => `${version.slice(1, 11).replaceAll('.', '-')}T12:00:00`;
