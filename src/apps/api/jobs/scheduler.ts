import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from '@platform/db/db.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { logsDir } from '@platform/agents/run-files.js';
import { loadRepos } from '@platform/config/repos.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { hasDueWrites } from '@domains/model/outbox/outbox.js';
import { enqueue, lastQueuedOrStarted, pruneFinished } from './store.js';
import { IMPROVE_EVERY_MS } from '@domains/develop/autonomy/improve.js';
import { pruneDocker, pruneOrphanWorktrees } from './disk.js';
import { pruneWorkshops } from '@platform/agents/workshop.js';
import { pruneItemDocs } from '@apps/api/dashboard/items/doc-store.js';
import { applySettings } from '@platform/config/settings.js';
import { readFromDb } from '@platform/config/settings-store.js';
import { pruneWatch } from './watch/store.js';
import { startWatch } from './watch/watch.js';

// The scheduler (#235, stage 3): what cron did, inside the server. The tick
// — the reconciliation pass over every repo — is queued at the same times
// (every tickIntervalMinutes from the hour: :00 and :30 by default); one
// already queued isn't queued again, so a tick still running when the next
// time comes is followed by exactly one more, as .tick.pending did. And
// once in a while, what the cron wrapper pruned: logs and run records older
// than 14 days, and the queue's finished jobs.

const CHECK_MS = 20_000;
const PRUNE_EVERY_MS = 6 * 60 * 60_000;
export const RETENTION_DAYS = 14;

// The last time a tick was due, at or before `now`: the interval's last
// boundary, counted from the hour (from the day for intervals over 60).
export function lastBoundary(now: Date, intervalMinutes: number): Date {
  const base = new Date(now);
  base.setSeconds(0, 0);
  const span = intervalMinutes > 60 ? 24 * 60 : 60;
  const since = intervalMinutes > 60 ? base.getHours() * 60 + base.getMinutes() : base.getMinutes();
  const into = (since % span) % intervalMinutes;
  return new Date(base.getTime() - into * 60_000);
}

// Whether a tick is due: none queued or started since the last boundary.
export function tickDue(now: Date, intervalMinutes: number, last: Date | null): boolean {
  return !last || last.getTime() < lastBoundary(now, intervalMinutes).getTime();
}

// The values of Ajustes, read again before each pass. The runner lives for
// days, and a value saved in the dashboard lands in the API's process only:
// without this, a new tick interval waited for the runner's next restart.
// The jobs it starts read them on their own, as every process does at load.
// A database that doesn't answer keeps the values it had.
export async function refreshSettings(db: Db): Promise<void> {
  try {
    applySettings(config as unknown as Record<string, unknown>, await readFromDb(db));
  } catch (error) {
    log.error(`planificador: no se pudieron leer los ajustes, sigo con los que tenía: ${(error as Error).message}`);
  }
}

export async function scheduleTick(db: Db, now = new Date()): Promise<boolean> {
  await refreshSettings(db);
  if (!tickDue(now, config.tickIntervalMinutes, await lastQueuedOrStarted(db, 'tick', { whole: true }))) return false;
  const id = await enqueue(db, 'tick', { dedupeKey: 'tick' });
  if (id) log.info(`planificador: tick en cola (${id})`);
  return true;
}

// The periodic review (#739, domains/develop/autonomy/improve.ts): once a week per
// repo, on Mondays from 12:00 UTC, out of the way of the night. A repo whose
// last one is less than a week old waits; one with few cases ends at once.
// Only with Métricas on: its proposals are read and decided there.
export function improveDue(now: Date, last: Date | null): boolean {
  if (now.getUTCDay() !== 1 || now.getUTCHours() < 12) return false;

  return !last || now.getTime() - last.getTime() >= IMPROVE_EVERY_MS - 24 * 60 * 60 * 1000;
}

export async function scheduleImprove(db: Db, now = new Date(), repos: () => Promise<RepoEntry[]> = loadRepos): Promise<string[]> {
  if (!config.metricsEnabled || !improveDue(now, null)) return [];
  const queued: string[] = [];
  for (const entry of await repos()) {
    if (!improveDue(now, await lastQueuedOrStarted(db, 'improve', { repo: entry.productRepo }))) continue;
    const id = await enqueue(db, 'improve', { repo: entry.productRepo, dedupeKey: `improve:${entry.productRepo}` });
    if (id) queued.push(entry.productRepo);
  }
  if (queued.length) log.info(`planificador: revisión periódica en cola (${queued.join(', ')})`);
  return queued;
}

// The outbox's dispatcher (#501, §7): a pass whenever a write is due,
// checked on every round of the scheduler. One queued is enough (dedupe);
// with nothing due, nothing is queued, so a server whose model nobody
// writes yet runs no pass.
export async function scheduleOutbox(db: Db, now = new Date()): Promise<boolean> {
  if (!(await hasDueWrites(db, now))) return false;

  const id = await enqueue(db, 'outbox', { dedupeKey: 'outbox' });
  if (id) log.info(`planificador: despacho del outbox en cola (${id})`);

  return id !== null;
}

// The portal's requests by their works (#838, portal/progress.ts): a pass
// whenever the model moved a work, a change or a release since the last one this
// process saw, and one when it starts. One queued is enough (dedupe): the
// pass reads what the model says now, not the events.
const PROGRESS_KINDS = ['work.state', 'change.created', 'change.state', 'release.state'];
let progressSeen: string | null = null;

export async function schedulePortalProgress(db: Db): Promise<boolean> {
  const row = await db
    .selectFrom('events')
    .select((eb) => eb.fn.max('id').as('last'))
    .where('kind', 'in', PROGRESS_KINDS)
    .executeTakeFirst();
  const last = row?.last == null ? '' : String(row.last);
  if (last === progressSeen) return false;

  const id = await enqueue(db, 'portal-progress', { dedupeKey: 'portal-progress' });
  progressSeen = last;
  if (id) log.info(`planificador: seguimiento de los pedidos en cola (${id})`);

  return true;
}

// tick-<day>.log files and runs/<day>/ folders older than RETENTION_DAYS.
export async function pruneLogs(dir = logsDir(), now = Date.now()): Promise<number> {
  const old = (mtimeMs: number) => now - mtimeMs > RETENTION_DAYS * 24 * 60 * 60_000;
  let removed = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!/^tick-\d{4}-\d{2}-\d{2}\.log$/.test(name)) continue;
    if (old((await stat(join(dir, name))).mtimeMs)) {
      await rm(join(dir, name), { force: true });
      removed++;
    }
  }
  for (const name of await readdir(join(dir, 'runs')).catch(() => [] as string[])) {
    const path = join(dir, 'runs', name);
    if (old((await stat(path)).mtimeMs)) {
      await rm(path, { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}

// What ronin leaves on disk (#730): Docker's images and cache, the
// worktrees of repos no longer in repos.json, and the PRs' workshops past
// their limit (#898). A failure is logged and waits
// for the next time.
async function pruneDisk(): Promise<void> {
  const docker = await pruneDocker().catch((error) => {
    log.error('planificador: no se pudo limpiar Docker', error);
    return [];
  });
  const orphans = await loadRepos()
    .then((entries) => pruneOrphanWorktrees(entries))
    .catch((error) => {
      log.error('planificador: no se pudo limpiar los worktrees de repositorios que ya no están', error);
      return [];
    });
  const workshops = await pruneWorkshops().catch((error) => {
    log.error('planificador: no se pudo acotar el disco de los talleres', error);
    return [];
  });
  if (docker.length) log.info(`planificador: limpieza de Docker, ${docker.join(', ')}`);
  if (workshops.length)
    log.info(`planificador: ${workshops.length} taller(es) sin usar hace más tiempo, borrados por el límite de disco (sus sesiones quedan)`);
  if (orphans.length) log.info(`planificador: worktrees borrados de ${orphans.join(', ')}, que ya no están en los repositorios`);
}

export function startScheduler(db: Db): () => void {
  let lastPrune = 0;
  let busy = false;
  const pass = async () => {
    if (busy) return;
    busy = true;
    try {
      await scheduleTick(db);
      await scheduleOutbox(db).catch((error) => log.error('planificador: no se pudo encolar el despacho del outbox', error));
      await schedulePortalProgress(db).catch((error) => log.error('planificador: no se pudo encolar el seguimiento de los pedidos', error));
      await scheduleImprove(db).catch((error) => log.error('planificador: no se pudo encolar la revisión periódica', error));
      if (Date.now() - lastPrune > PRUNE_EVERY_MS) {
        lastPrune = Date.now();
        const [files, jobs, docs] = await Promise.all([pruneLogs(), pruneFinished(db, RETENTION_DAYS), pruneItemDocs(db), pruneWatch(db)]);
        if (files || jobs) log.info(`planificador: limpieza, ${files} archivo(s) de log y ${jobs} trabajo(s) viejos`);
        if (docs) log.info(`planificador: ${docs} ficha(s) guardadas que nadie abrió en un mes, borradas`);
        await pruneDisk();
      }
    } catch (error) {
      log.error('planificador: falló una vuelta', error);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void pass(), CHECK_MS);
  timer.unref();
  void pass();
  const stopWatch = startWatch(db);
  log.info(`planificador: un tick cada ${config.tickIntervalMinutes} min`);

  return () => {
    clearInterval(timer);
    stopWatch();
  };
}
