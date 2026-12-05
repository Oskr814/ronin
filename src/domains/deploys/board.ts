import { sameLogin } from '@platform/github/login.js';
import { config } from '@platform/config/config.js';
import { withResourceLock } from '@platform/locks/locks.js';
import { log } from '@platform/logger.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { getAutoDeploy } from '@platform/state/local-state.js';
import { DeployError, pendingChanges, planRelease, problemText, publishRelease, readRepo } from './deploy.js';
import { followDeploys } from './follow.js';
import { listDeploys } from './store.js';
import type { DeployRecord, RepoRead, Pending, PendingChange, Plan, ReleaseRequest } from './types.js';
import { DomainError } from '@platform/errors.js';
import { followSoon } from './follow.js';

// The dashboard's deploys (#158): each repo with `deploy` in repos.json,
// what's merged and not deployed yet, its last releases and how their
// workflow went, and the dialog's plan and publish — all through deploy/,
// which knows nothing of the dashboard. Admins only (apps/api/http/dashboard.ts).

export class DeployBoardError extends DomainError {}

// The last releases a repo's card shows.
const RELEASES_SHOWN = 8;

const changeView = (c: PendingChange) => ({ sha: c.sha, subject: c.subject, pr: c.pr, apps: c.apps, pedidos: c.pedidos });
const pendingView = (p: Pending) => ({ base: p.base?.tag ?? null, head: p.head, changes: p.changes.map(changeView) });
// An automatic batch of the portal's requests (#353) is published by ronin itself.
const deployView = (d: DeployRecord) => ({
  state: d.state,
  mode: d.mode,
  by: d.by,
  auto: sameLogin(d.by, config.githubLogin),
  at: d.at,
  pedidos: d.pedidos,
  changes: d.changes.length,
  runs: d.runs ?? [],
  ...(d.releaseError ? { releaseError: d.releaseError } : {}),
});

export function planView(plan: Plan) {
  return {
    tag: plan.tag,
    prerelease: plan.prerelease,
    mode: plan.mode,
    base: plan.base?.tag ?? null,
    target: plan.target,
    changes: plan.changes.map(changeView),
    apps: plan.apps,
    notes: plan.notes,
    problems: plan.problems,
    messages: plan.problems.map(problemText),
    fingerprint: plan.fingerprint,
  };
}

// What readRepo read of each repo (a fetch and two GitHub calls, 1 to 3 s),
// kept for config.dashboard.githubTtlSeconds: the page asks again every 10 to 30 s
// while open. Older than that, the previous read is served while the next one
// is on its way, as the dashboard's GitHub cache does. A publish forgets it,
// so the new release shows on the next read. The plan and the publish always
// read fresh (deploy.ts).
const reads = new Map<string, { data?: RepoRead; readAt: number; reading?: Promise<RepoRead> }>();

function cachedRead(repo: string, now = Date.now()): Promise<RepoRead> {
  const entry = reads.get(repo) ?? { readAt: 0 };
  reads.set(repo, entry);
  if (entry.data && now - entry.readAt < config.dashboard.githubTtlSeconds * 1000) return Promise.resolve(entry.data);
  entry.reading ??= readRepo()
    .then((data) => {
      entry.data = data;
      entry.readAt = Date.now();
      return data;
    })
    .finally(() => {
      entry.reading = undefined;
    });
  if (!entry.data) return entry.reading;
  // Its failure is the next request's to see, if there's no newer read by then.
  entry.reading.catch((error) => log.error(`tablero: no se pudieron leer los despliegues de ${repo}`, error));
  return Promise.resolve(entry.data);
}

// What's pending, worked out from a read with git (log, cherry and the
// release's place on the branch, hundreds of ms on a big repo): the same
// while the read is, so it's worked out once per read, not on every ask
// (#504). A publish forgets the read, and with it this. A failure isn't kept.
const pendings = new WeakMap<RepoRead, Map<boolean, Promise<Pending>>>();

function cachedPending(read: RepoRead, prerelease: boolean): Promise<Pending> {
  const byKind = pendings.get(read) ?? new Map<boolean, Promise<Pending>>();
  pendings.set(read, byKind);
  let pending = byKind.get(prerelease);
  if (!pending) {
    pending = pendingChanges(prerelease ? { prerelease: true } : {}, read);
    byKind.set(prerelease, pending);
    pending.catch(() => byKind.delete(prerelease));
  }
  return pending;
}

// A deploy still going is followed from here too, so the page sees it end
// without waiting for the tick or the webhook. In the background, and at
// most every FOLLOW_EVERY_MS per repo, as followSoon does (#504): the card
// answers with what's recorded, and the page's next ask, 10 to 30 s later,
// sees what the follow found. It used to wait for it, GitHub's runs of the
// tag on every ask, up to 30 s.
const FOLLOW_EVERY_MS = 20_000;
const followedAt = new Map<string, number>();

function followInBackground(entry: RepoEntry, now = Date.now()): void {
  if (now - (followedAt.get(entry.productRepo) ?? 0) < FOLLOW_EVERY_MS) return;
  followedAt.set(entry.productRepo, now);
  withResourceLock('deploys', 'skip', () => followDeploys()).catch((error) => log.error('tablero: no se pudieron seguir los despliegues', error));
}

export function resetDeployReads(): void {
  reads.clear();
  followedAt.clear();
}

// One repo's card.
async function repoView(entry: RepoEntry) {
  return withActiveRepo(entry, async () => {
    if ((await listDeploys(entry.productRepo)).some((d) => d.state === 'running')) followInBackground(entry);
    // One fetch and one read of GitHub for both kinds of release and the releases shown.
    const read = await cachedRead(entry.productRepo);
    const [pending, prePending, records, auto] = await Promise.all([
      cachedPending(read, false),
      entry.deploy?.prerelease ? cachedPending(read, true) : null,
      listDeploys(entry.productRepo),
      entry.deploy?.auto ? getAutoDeploy() : undefined,
    ]);
    const releases = read.releases.filter((r) => !r.isDraft).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
    const latest = releases.find((r) => !r.isPrerelease)?.tagName;
    const shown = releases.slice(0, RELEASES_SHOWN).map((r) => {
      const record = records.find((d) => d.tag === r.tagName);
      return {
        tag: r.tagName,
        name: r.name,
        at: r.publishedAt,
        prerelease: r.isPrerelease,
        latest: r.tagName === latest,
        url: r.url,
        ...(record ? { deploy: deployView(record) } : {}),
      };
    });
    // A tag ronin pushed whose release couldn't be created: GitHub doesn't list it.
    const orphans = records
      .filter((d) => d.releaseError && !releases.some((r) => r.tagName === d.tag))
      .map((d) => ({ tag: d.tag, name: d.tag, at: d.at, prerelease: d.prerelease, latest: false, url: '', deploy: deployView(d) }));
    return {
      repo: entry.productRepo,
      branch: pending.branch,
      prerelease: Boolean(entry.deploy?.prerelease),
      selective: Boolean(entry.deploy?.selective),
      // The automatic deploy of the requests (#353): its tag's pattern, and
      // why its last pass published nothing, if something stood in the way.
      auto: entry.deploy?.auto ? { tag: entry.deploy.auto.tag, problem: auto?.problem ?? null, at: auto?.at ?? null } : null,
      pending: pendingView(pending),
      ...(prePending ? { prePending: pendingView(prePending) } : {}),
      releases: [...orphans, ...shown],
    };
  });
}

export async function deploysView(entries: RepoEntry[]) {
  return Promise.all(
    entries
      .filter((e) => e.deploy)
      .map((entry) =>
        repoView(entry).catch((error) => {
          log.error(`tablero: no se pudieron leer los despliegues de ${entry.productRepo}`, error);
          return { repo: entry.productRepo, error: (error as Error).message.split('\n')[0] };
        }),
      ),
  );
}

export interface ReleaseBody extends ReleaseRequest {
  title?: string;
  notes?: string;
  fingerprint?: string;
}

export function parseRelease(body: Record<string, unknown>): ReleaseBody {
  const { tag, prs, prerelease, title, notes, fingerprint } = body;
  if (typeof tag !== 'string' || !tag.trim()) throw new DeployBoardError('falta el tag');
  if (prs !== 'all' && !(Array.isArray(prs) && prs.every((n) => Number.isInteger(n) && n > 0)))
    throw new DeployBoardError('prs debe ser "all" o una lista de números de pull request');
  if (prerelease !== undefined && typeof prerelease !== 'boolean') throw new DeployBoardError('prerelease debe ser true o false');
  for (const [name, value] of Object.entries({ title, notes, fingerprint })) {
    if (value !== undefined && typeof value !== 'string') throw new DeployBoardError(`${name} debe ser un texto`);
  }
  if (typeof notes === 'string' && notes.length > 20_000) throw new DeployBoardError('las notas son demasiado largas');
  return {
    tag: tag.trim(),
    prs: prs as ReleaseBody['prs'],
    ...(prerelease !== undefined ? { prerelease } : {}),
    ...(typeof title === 'string' ? { title } : {}),
    ...(typeof notes === 'string' ? { notes } : {}),
    ...(typeof fingerprint === 'string' ? { fingerprint } : {}),
  };
}

export async function planBoardRelease(entry: RepoEntry, body: ReleaseBody) {
  return withActiveRepo(entry, async () => {
    try {
      return planView(await planRelease(body));
    } catch (error) {
      if (error instanceof DeployError) throw new DeployBoardError(error.message);
      throw error;
    }
  });
}

export async function publishBoardRelease(entry: RepoEntry, body: ReleaseBody, login: string) {
  return withActiveRepo(entry, async () => {
    try {
      const record = await publishRelease({ ...body, by: login }).finally(() => reads.delete(entry.productRepo));
      // Followed from here until its workflow ends (#462): its people hear
      // it's live right away. The tick goes on if this process restarts.
      void followSoon(record);
      return { tag: record.tag, url: record.url, pedidos: record.pedidos };
    } catch (error) {
      if (error instanceof DeployError) throw new DeployBoardError(error.message, { status: 409, details: error.plan ? { plan: planView(error.plan) } : {} });
      throw error;
    }
  });
}
