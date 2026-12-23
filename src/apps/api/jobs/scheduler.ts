import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from '@platform/db/db.js';
import { config, defaultGithubToken } from '@platform/config/config.js';
import { identityOf } from '@platform/integrations/registry/identities.js';
import { log } from '@platform/logger.js';
import { logsDir } from '@platform/agents/run-files.js';
import { loadRepos } from '@platform/config/repos.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { workingIssues } from '@domains/model/ingest.js';
import { openLinkedPrs } from '@domains/model/linked-changes.js';
import { hasDueWrites } from '@domains/model/outbox/outbox.js';
import { GithubClient } from '@platform/integrations/github/client.js';
import { publishQuietly, type LiveEvent } from '@platform/events/bus.js';
import { NO_PROBE, probeRepo, type Probed, type ProbeState } from '@platform/integrations/github/probe.js';
import { enqueue, lastQueuedOrStarted, pruneFinished } from './store.js';
import { install } from '@platform/config/reach.js';
import { IMPROVE_EVERY_MS } from '@domains/develop/autonomy/improve.js';
import { pruneDocker, pruneOrphanWorktrees } from './disk.js';
import { pruneWorkshops } from '@platform/agents/workshop.js';
import { pruneItemDocs } from '@apps/api/dashboard/items/doc-store.js';
import { applySettings } from '@platform/config/settings.js';
import { readFromDb } from '@platform/config/settings-store.js';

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
export function improveDue(now: Date, last: Date | null): boolean {
  if (now.getUTCDay() !== 1 || now.getUTCHours() < 12) return false;

  return !last || now.getTime() - last.getTime() >= IMPROVE_EVERY_MS - 24 * 60 * 60 * 1000;
}

export async function scheduleImprove(db: Db, now = new Date(), repos: () => Promise<RepoEntry[]> = loadRepos): Promise<string[]> {
  if (!improveDue(now, null)) return [];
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

// What tells the planner something changed outside, besides the webhooks: a
// probe of each repo (platform/integrations/github/probe.ts), every minute
// while a work of the repo waits for something (in progress or in review in
// the model, or a PR linked by hand to an issue, #955), every 10 when none
// does. When it changed, a tick of that repo
// only, and an event (`github`, with what changed) for the dashboard, which
// reads it again as after a webhook (#641). The tick every
// tickIntervalMinutes stays, over every repo: it's the reconciliation.
//
// Without webhooks (personal, #503) it's the only way; with them (#617) a
// safety net: a delivery GitHub lost waits 10 minutes at most, not until the
// next tick. Then a change a delivery of the repo already brought since the
// last probe asks for nothing more.
export const PROBE_WAITING_MS = 60_000;
export const PROBE_IDLE_MS = 10 * 60_000;

export interface ProbeDeps {
  repos: () => Promise<RepoEntry[]>;
  // Whether a work of the repo waits for something outside.
  waiting: (repo: string) => Promise<boolean>;
  // The open PRs linked by hand to an issue (#945): someone may push to
  // them from outside ronin (#955), so they're watched as a waiting work.
  linked?: (repo: string) => Promise<number[]>;
  probe: (repo: string, last: ProbeState, opts: { prs: boolean; linked?: number[] }) => Promise<Probed>;
  // Tells the dashboard what changed in the repo.
  tell: (event: LiveEvent) => void;
  // With webhooks: when the repo's last delivery came, or null.
  delivered?: (repo: string) => Promise<Date | null>;
}

const probes = new Map<string, { state: ProbeState; nextAt: number; at: number }>();

export async function scheduleProbes(db: Db, now = Date.now(), deps: ProbeDeps = probeDeps(db)): Promise<string[]> {
  const ticked: string[] = [];
  for (const entry of await deps.repos()) {
    const repo = entry.productRepo;
    const known = probes.get(repo) ?? { state: NO_PROBE, nextAt: 0, at: 0 };
    if (now < known.nextAt) continue;

    const linked = deps.linked ? await deps.linked(repo) : [];
    const waiting = (await deps.waiting(repo)) || linked.length > 0;
    try {
      const { changed, numbers, next } = await deps.probe(repo, known.state, { prs: waiting, linked });
      probes.set(repo, { state: next, nextAt: now + (waiting ? PROBE_WAITING_MS : PROBE_IDLE_MS), at: now });
      if (!changed) continue;

      // The first probe has nothing to compare with; a webhook since the last one brought it.
      const delivered = deps.delivered ? await deps.delivered(repo) : null;
      if (deps.delivered && (!known.at || (delivered && delivered.getTime() >= known.at))) continue;

      deps.tell({ type: 'github', repo, numbers });

      const id = await enqueue(db, 'tick', { repo, dedupeKey: `tick:${repo}` });
      if (id) {
        ticked.push(repo);
        log.info(`planificador: algo cambió en ${repo}, tick en cola (${id})`);
      }
    } catch (error) {
      probes.set(repo, { state: known.state, nextAt: now + PROBE_WAITING_MS, at: known.at });
      log.error(`planificador: no se pudo ver si cambió algo en ${repo}`, error);
    }
  }

  return ticked;
}

function probeDeps(db: Db): ProbeDeps {
  // Each repo with its workspace's GitHub (#688): another workspace's App
  // is the only one that sees its repos.
  const clientOf = (repo: string) => new GithubClient({ token: identityOf(repo)?.token || defaultGithubToken(), baseUrl: config.githubApiUrl });
  return {
    repos: loadRepos,
    waiting: async (repo) => (await workingIssues(db, repo)).size > 0,
    linked: async (repo) => (await openLinkedPrs(db, repo)).map((linked) => linked.pr),
    probe: (repo, last, opts) => probeRepo(clientOf(repo), repo, last, opts),
    tell: (event) => publishQuietly(db, event),
    ...(install().webhooks ? { delivered: (repo: string) => lastQueuedOrStarted(db, 'event', { repo }) } : {}),
  };
}

// For tests: as if no repo had been probed yet.
export function resetProbes(): void {
  probes.clear();
}

// For tests: as if no hour had been checked yet.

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
      if (install().probe) await scheduleProbes(db).catch((error) => log.error('planificador: no se pudieron sondear los repositorios', error));
      if (Date.now() - lastPrune > PRUNE_EVERY_MS) {
        lastPrune = Date.now();
        const [files, jobs, docs] = await Promise.all([pruneLogs(), pruneFinished(db, RETENTION_DAYS), pruneItemDocs(db)]);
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
  log.info(
    `planificador: un tick cada ${config.tickIntervalMinutes} min${install().probe ? `, y una sonda de cada repositorio cada 1 a 10 min${install().webhooks ? ', por si se pierde un webhook' : ', sin webhooks'}` : ''}`,
  );
  return () => clearInterval(timer);
}
