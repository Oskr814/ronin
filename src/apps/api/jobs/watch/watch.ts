import type { Db } from '@platform/db/db.js';
import { config, defaultGithubToken } from '@platform/config/config.js';
import { install } from '@platform/config/reach.js';
import { loadRepos } from '@platform/config/repos.js';
import { publishQuietly, type LiveEvent } from '@platform/events/bus.js';
import { callsOf } from '@platform/integrations/calls.js';
import { GithubClient } from '@platform/integrations/github/client.js';
import { probeChange, probeList, probeReleases, probeRuns } from '@platform/integrations/github/probe.js';
import { identityOf } from '@platform/integrations/registry/identities.js';
import { trackerNumbered } from '@platform/integrations/registry/numbered-issues.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { log } from '@platform/logger.js';
import { workingIssues } from '@domains/model/ingest.js';
import { staleProjects } from '@domains/model/projects/store.js';
import { openChanges, shownChanges } from '@domains/model/watched.js';
import { followedDeploys, hasUnrecorded } from '@domains/deploys/watched.js';
import type { EventHandlerRequest } from '@apps/api/webhooks/handler.js';
import { enqueue, enqueueEvent, lastQueuedOrStarted } from '../store.js';
import { DeployWatch } from './deploys.js';
import { GithubWatch } from './github.js';
import { learnChecks, typicalChecks, viewingNow, workingNow } from './store.js';
import { TrackerWatch } from './trackers.js';

// The periodic queries (#1293): one pass every few seconds takes from the
// model what may still change outside ronin, and asks for what's due.

const PASS_MS = 5_000;
const HOUR_MS = 60 * 60_000;

function queueTick(db: Db) {
  return async (repo: string): Promise<void> => {
    const id = await enqueue(db, 'tick', { repo, dedupeKey: `tick:${repo}` });
    if (id) log.info(`consultas periódicas: algo cambió en ${repo}, tick en cola (${id})`);
  };
}

// Each repository with its workspace's GitHub (#688): another workspace's
// App is the only one that sees its repositories.
const clientOf = (repo: string) => new GithubClient({ token: identityOf(repo)?.token || defaultGithubToken(), baseUrl: config.githubApiUrl });

function githubWatch(db: Db): GithubWatch {
  return new GithubWatch({
    repos: async () => (await loadRepos()).map((entry) => entry.productRepo),
    changes: () => openChanges(db),
    shown: () => shownChanges(db),
    stale: (repo) => staleProjects(db, { repo }),
    viewing: () => viewingNow(db),
    working: () => workingNow(db),
    waiting: async (repo) => (await workingIssues(db, repo)).size > 0,
    kind: async (repo) => ((await trackerNumbered(repo)) ? 'issues' : 'pulls'),
    list: (repo, last, kind) => probeList(clientOf(repo), repo, last, kind),
    change: (repo, number, last, opts) => probeChange(clientOf(repo), repo, number, last, opts),
    typical: () => typicalChecks(db),
    learn: (repo, ms) => learnChecks(db, repo, ms),
    tell: (event: LiveEvent) => publishQuietly(db, event),
    tick: queueTick(db),
    ...(install().webhooks ? { delivered: (repo: string) => lastQueuedOrStarted(db, 'event', { repo, delivered: true }) } : {}),
  });
}

// The run a workflow_run delivery would start (webhooks/events.ts), with its
// key: one already queued by either is enough.
async function queueFollow(db: Db, repo: string): Promise<void> {
  const payload: EventHandlerRequest = { repo, scope: { flows: ['deploys'], resources: ['deploys'] }, receivedAt: Date.now(), probed: true };
  const { id, joined } = await enqueueEvent(db, { repo, payload, dedupeKey: `event:${JSON.stringify([repo, ['deploys']])}` });
  if (!joined) log.info(`consultas periódicas: se movió un despliegue de ${repo}, seguimiento en cola (${id})`);
}

function deployWatch(db: Db): DeployWatch {
  return new DeployWatch({
    // As the tick: where ronin takes only what's delegated, it deploys nothing.
    repos: async () => (install().takes === 'delegated' ? [] : (await loadRepos()).filter((entry) => entry.deploy).map((entry) => entry.productRepo)),
    followed: () => followedDeploys(db),
    viewing: () => viewingNow(db),
    releases: (repo, last) => probeReleases(clientOf(repo), repo, last),
    unrecorded: (repo, releases) => hasUnrecorded(repo, releases),
    runs: (deploy, last) => probeRuns(clientOf(deploy.repo), deploy.repo, deploy, last),
    follow: (repo) => queueFollow(db, repo),
  });
}

function trackerWatch(db: Db): TrackerWatch {
  return new TrackerWatch({
    db,
    resolve: (connectionId) => connectionRegistry().resolve(connectionId, 'issues'),
    viewing: () => viewingNow(db),
    working: () => workingNow(db),
    tell: (event) => publishQuietly(db, event),
    tick: queueTick(db),
  });
}

// What the last whole hour spent, once.
async function sayCalls(db: Db, hour: number): Promise<void> {
  const calls = await callsOf(db, hour);
  if (!calls.length) return;

  log.info(
    `integraciones: consultas de la última hora: ${calls.map((c) => `${c.integration} ${c.calls}${c.unchanged ? ` (${c.unchanged} sin cambios)` : ''}`).join(', ')}`,
  );
}

export function startWatch(db: Db): () => void {
  if (!install().probe) return () => {};

  const [github, deploys, trackers] = [githubWatch(db), deployWatch(db), trackerWatch(db)];
  let hour = Math.floor(Date.now() / HOUR_MS);
  // Each on its own: a slow tracker doesn't hold GitHub's back.
  const alone = (what: string, pass: () => Promise<void>) => {
    let busy = false;

    return async () => {
      if (busy) return;
      busy = true;
      await pass().catch((error: unknown) => log.error(`consultas periódicas: falló una vuelta de ${what}`, error));
      busy = false;
    };
  };
  const passes = [
    alone('GitHub', () => github.pass()),
    alone('los despliegues', () => deploys.pass()),
    alone('los trackers', () => trackers.pass()),
    alone('la cuenta', async () => {
      const now = Math.floor(Date.now() / HOUR_MS);
      if (now === hour) return;
      const last = hour;
      hour = now;
      await sayCalls(db, last * HOUR_MS);
    }),
  ];
  const timer = setInterval(() => passes.forEach((pass) => void pass()), PASS_MS);
  timer.unref();

  return () => clearInterval(timer);
}
