import type { Db } from '@platform/db/db.js';
import { config, defaultGithubToken } from '@platform/config/config.js';
import { install } from '@platform/config/reach.js';
import { loadRepos } from '@platform/config/repos.js';
import { publishQuietly, type LiveEvent } from '@platform/events/bus.js';
import { callsOf } from '@platform/integrations/calls.js';
import { GithubClient } from '@platform/integrations/github/client.js';
import { probeChange, probeList } from '@platform/integrations/github/probe.js';
import { identityOf } from '@platform/integrations/registry/identities.js';
import { trackerNumbered } from '@platform/integrations/registry/numbered-issues.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { log } from '@platform/logger.js';
import { workingIssues } from '@domains/model/ingest.js';
import { staleProjects } from '@domains/model/projects/store.js';
import { openChanges, shownChanges } from '@domains/model/watched.js';
import { enqueue, lastQueuedOrStarted } from '../store.js';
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

function githubWatch(db: Db): GithubWatch {
  // Each repository with its workspace's GitHub (#688): another workspace's
  // App is the only one that sees its repositories.
  const clientOf = (repo: string) => new GithubClient({ token: identityOf(repo)?.token || defaultGithubToken(), baseUrl: config.githubApiUrl });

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
    ...(install().webhooks ? { delivered: (repo: string) => lastQueuedOrStarted(db, 'event', { repo }) } : {}),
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

  const [github, trackers] = [githubWatch(db), trackerWatch(db)];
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
