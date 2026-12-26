import { log } from '@platform/logger.js';
import { NO_RELEASES, NO_RUNS, type ReleasesProbe, type ReleasesSeen, type RunsProbe, type RunsSeen } from '@platform/integrations/github/probe.js';
import type { FollowedDeploy } from '@domains/deploys/watched.js';
import { CHECKS_MS, SLOW_MS, VIEWED_MS, backoff } from './cadence.js';
import { LIST_IDLE_MS, retryIn } from './github.js';

// The releases made outside ronin and how each deploy ends (#1476), in the
// repositories that deploy, with the cheap probes of
// platform/integrations/github/probe.ts:
//
// - Each repository's releases: every 5 minutes, or 30 s with its dashboard open.
// - The workflows of each release that still goes: 15 s after something
//   moved, up to a minute while nothing does. A failed one, every 10
//   minutes: someone may run it again.
//
// What moved runs only the flow that follows deploys, as a webhook would,
// and not a tick of the whole repository. With webhooks it's asked too,
// whatever a delivery brought: following a deploy twice changes nothing.

export interface DeployWatchDeps {
  // Only the ones ronin deploys.
  repos: () => Promise<string[]>;
  followed: () => Promise<FollowedDeploy[]>;
  viewing: () => Promise<Set<string>>;
  releases: (repo: string, last: ReleasesSeen) => Promise<ReleasesProbe>;
  // Whether any of these is one ronin has no record of.
  unrecorded: (repo: string, releases: ReleasesProbe['releases']) => Promise<boolean>;
  runs: (deploy: FollowedDeploy, last: RunsSeen) => Promise<RunsProbe>;
  follow: (repo: string) => Promise<void>;
}

interface Asked<T> {
  seen: T;
  nextAt: number;
}

interface AskedRuns extends Asked<RunsSeen> {
  quiet: number;
  // As the record had it: one that starts again is asked for at once.
  state: FollowedDeploy['state'];
}

export class DeployWatch {
  private readonly releases = new Map<string, Asked<ReleasesSeen> & { viewed: boolean }>();
  private readonly runs = new Map<string, AskedRuns>();

  constructor(private readonly deps: DeployWatchDeps) {}

  async pass(now = Date.now()): Promise<void> {
    const repos = await this.deps.repos();
    if (!repos.length) return;

    const [viewing, followed] = await Promise.all([this.deps.viewing(), this.deps.followed()]);
    const deploys = followed.filter((d) => repos.includes(d.repo));
    const keys = new Set(deploys.map(keyOf));
    for (const key of this.runs.keys()) if (!keys.has(key)) this.runs.delete(key);
    for (const repo of this.releases.keys()) if (!repos.includes(repo)) this.releases.delete(repo);

    // One at a time: they're few, and most aren't due.
    const moved = new Set<string>();
    for (const repo of repos) if (await this.lookAtReleases(repo, viewing.has(repo), now)) moved.add(repo);
    for (const deploy of deploys) if (await this.lookAtRuns(deploy, now)) moved.add(deploy.repo);
    for (const repo of moved) await this.deps.follow(repo);
  }

  // Whether there's a new one to follow.
  private async lookAtReleases(repo: string, viewed: boolean, now: number): Promise<boolean> {
    const known = this.releases.get(repo) ?? { seen: NO_RELEASES, nextAt: 0, viewed: false };
    if (!(viewed && !known.viewed) && now < known.nextAt) return false;

    try {
      const { changed, releases, seen } = await this.deps.releases(repo, known.seen);
      const found = changed && (await this.deps.unrecorded(repo, releases));
      this.releases.set(repo, { seen, viewed, nextAt: now + (viewed ? VIEWED_MS : SLOW_MS) });

      return found;
    } catch (error) {
      this.releases.set(repo, { ...known, viewed, nextAt: now + retryIn(error, now) });
      log.error(`consultas periódicas: no se pudo ver si hay releases nuevos en ${repo}`, error);

      return false;
    }
  }

  // Whether its workflows say something else than its record.
  private async lookAtRuns(deploy: FollowedDeploy, now: number): Promise<boolean> {
    const key = keyOf(deploy);
    const known = this.runs.get(key) ?? { seen: NO_RUNS, nextAt: 0, quiet: 0, state: deploy.state };
    const again = deploy.state === 'running' && known.state === 'failed';
    if (!again && now < known.nextAt) return false;

    try {
      const { changed, state, seen } = await this.deps.runs(deploy, known.seen);
      const quiet = changed || again ? 0 : known.quiet + 1;
      const wait = deploy.state === 'running' ? backoff(quiet, CHECKS_MS) : LIST_IDLE_MS;
      this.runs.set(key, { seen, quiet, state: deploy.state, nextAt: now + wait });
      // No run yet says nothing: the tick gives it up after a while.
      const says = state === 'none' ? deploy.state : { pending: 'running', success: 'deployed', failure: 'failed' }[state];

      return changed && says !== deploy.state;
    } catch (error) {
      this.runs.set(key, { ...known, state: deploy.state, nextAt: now + retryIn(error, now) });
      log.error(`consultas periódicas: no se pudo ver cómo va el despliegue de ${deploy.tag} en ${deploy.repo}`, error);

      return false;
    }
  }
}

const keyOf = ({ repo, tag }: FollowedDeploy): string => `${repo} ${tag}`;
