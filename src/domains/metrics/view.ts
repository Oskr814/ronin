import { log } from '@platform/logger.js';
import { getDb } from '@platform/db/db.js';
import { readAsks } from '@domains/review/asks/store.js';
import { listRoninBlocks } from './blocked.js';
import type { Period, TeamData } from './types.js';
import { computeMetrics, PERIODS } from './compute.js';
import { computeRequestMetrics } from './requests.js';
import { computeMisses } from './misses.js';
import { readTeamData, roninName } from './read.js';
import { lastSync, metricsWorkspaces, syncWorkspace, type MetricsWorkspace } from './sync.js';
import { listUsers } from '@domains/access/accounts.js';
import { listRequestRecords } from '../model/requests/read.js';

export { PERIODS } from './compute.js';
export type { Period } from './types.js';

// The dashboard's Métricas (#222, #839): each workspace brought up to date
// from its integrations at most every FRESH_MS, whoever asks; while a read
// is on its way what's kept is served, and a read that fails leaves it with
// its error.
const FRESH_MS = 10 * 60_000;

interface Entry {
  readAt: number;
  error?: string;
  reading?: Promise<void>;
}
const cache = new Map<string, Entry>();

async function freshen(ws: MetricsWorkspace, now: number): Promise<{ workspace: string; syncedAt: string | null; error?: string }> {
  const entry = cache.get(ws.id) ?? { readAt: 0 };
  cache.set(ws.id, entry);
  if (now - entry.readAt >= FRESH_MS && !entry.reading) {
    entry.reading = syncWorkspace(ws)
      .then(() => {
        entry.error = undefined;
      })
      .catch((error) => {
        log.error(`métricas: no se pudo leer el trabajo de ${ws.slug}`, error);
        entry.error = (error as Error).message.split('\n')[0];
      })
      .finally(() => {
        entry.readAt = now;
        entry.reading = undefined;
      });
  }
  // The first read ever is waited for; after that, what's kept is served.
  let at = await lastSync(ws);
  if (!at && entry.reading) {
    await entry.reading;
    at = await lastSync(ws);
  }

  return { workspace: ws.slug, syncedAt: at, ...(entry.error ? { error: entry.error } : {}) };
}

// The workspaces with a repo among these, with only those repos.
export async function visibleWorkspaces(repos: string[]): Promise<MetricsWorkspace[]> {
  return (await metricsWorkspaces()).flatMap((w) => {
    const seen = w.repos.filter((r) => repos.includes(r));

    return seen.length ? [{ ...w, repos: seen }] : [];
  });
}

export async function metricsView(workspaces: MetricsWorkspace[], days: Period, slug: string | null, now = Date.now()) {
  const shown = slug ? workspaces.filter((w) => w.slug === slug) : workspaces;
  const sources = await Promise.all(shown.map((w) => freshen(w, now)));
  const repos = shown.flatMap((w) => w.repos);
  const [data, blocks, asks] = await Promise.all([
    readTeamData(shown),
    listRoninBlocks(repos).catch((error) => {
      log.error('métricas: no se pudieron leer los bloqueos del modelo', error);
      return [];
    }),
    readAsks(getDb(), repos, new Date(now - days * 24 * 60 * 60_000)),
  ]);

  return {
    workspaces: workspaces.map((w) => ({ slug: w.slug, name: w.name })),
    workspace: slug,
    sources,
    ...computeMetrics({ data, blocks, ronin: roninName(), days, now }),
    misses: computeMisses(asks),
  };
}

// Métricas → Pedidos (#428): the portal's requests of the repos shown, with
// a big one's owner from the assignees of its issue.
export async function requestMetricsView(repos: string[], days: Period, repo: string | null, now = Date.now()) {
  const shown = repo ? repos.filter((r) => r === repo) : repos;
  const [requests, users, data] = await Promise.all([listRequestRecords(shown), listUsers(), teamDataOf(shown, now)]);
  const issues = new Map(data.issues.map((i) => [i.key, i.assignees] as const));
  return {
    repos,
    repo,
    ...computeRequestMetrics({
      requests,
      people: new Map(users.map((u) => [u.id, u.name])),
      assignees: (r, n) => issues.get(`${r}#${n}`) ?? [],
      days,
      now,
    }),
  };
}

// What Métricas has of the workspaces of these repos (Suscripción, #234).
export async function teamDataOf(repos: string[], now = Date.now()): Promise<TeamData> {
  const workspaces = await visibleWorkspaces(repos);
  await Promise.all(workspaces.map((w) => freshen(w, now)));

  return readTeamData(workspaces);
}

export function parsePeriod(value: string | null): Period | null {
  const n = Number(value ?? 30);
  return (PERIODS as number[]).includes(n) ? (n as Period) : null;
}

export function resetMetricsCache(): void {
  cache.clear();
}
