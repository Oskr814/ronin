import { activeRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { releasesOfPrs, type PrRelease } from '@domains/model/releases.js';
import { tellFollowers } from './notify.js';
import { addEvent, listRequests, updateRequest, type PortalRequest } from './requests.js';
import { requestWorkProgress } from './tracker.js';

// The releases each request's change went out in (#838): `deploys` leaves
// them in the model (change_releases), and the request takes them from
// there, in the same pass as its work (progress.ts). Each release's state
// goes in its activity once (published, deployed or failed); and once every
// merged pull request of it is live in a release (not a pre-release), it's
// `deployed`: its person sees it in the app. A big one's slices may go out
// in several: the last one is its release.

const WAITING = ['approved', 'fixing', 'done', 'resolved', 'big'];
const DONE = ['done', 'resolved'];

const noted = (r: PortalRequest, release: PrRelease) => (r.events ?? []).some((e) => e.kind === 'deploy' && e.tag === release.tag && e.state === release.state);

// Its merged pull requests: the one the request keeps and its work's.
async function mergedPrs(request: PortalRequest): Promise<number[]> {
  const prs = new Set<number>(request.pr !== undefined && DONE.includes(request.status) ? [request.pr] : []);
  const seen = request.work ? await requestWorkProgress(getDb(), request.work, request.repo) : null;
  for (const change of seen?.changes ?? []) if (change.state === 'merged') prs.add(change.pr);

  return [...prs];
}

// The release that made it live: every merged PR in a deployed one; the last.
function liveIn(prs: number[], releases: PrRelease[]): { tag: string; at: string } | null {
  const live = releases.filter((r) => r.state === 'deployed' && !r.prerelease);
  if (!prs.length || !prs.every((pr) => live.some((r) => r.pr === pr))) return null;

  const last = live
    .filter((r) => prs.includes(r.pr))
    .sort((a, b) => (a.endedAt ?? a.at).localeCompare(b.endedAt ?? b.at))
    .at(-1)!;

  return { tag: last.tag, at: last.endedAt ?? last.at };
}

async function step(request: PortalRequest): Promise<boolean> {
  const merged = await mergedPrs(request);
  const releases = await releasesOfPrs(getDb(), request.repo, [...new Set([...(request.pr !== undefined ? [request.pr] : []), ...merged])]);
  const fresh = releases.filter((r, i) => !noted(request, r) && releases.findIndex((o) => o.tag === r.tag) === i);
  const live = DONE.includes(request.status) ? liveIn(merged, releases) : null;
  if (!fresh.length && !live) return false;

  await updateRequest(request.number, (r) => {
    for (const release of fresh)
      addEvent(r, { kind: 'deploy', tag: release.tag, state: release.state, prerelease: release.prerelease }, new Date(release.endedAt ?? release.at));
    if (live) r.deployed = live;
  });
  if (live) await tellFollowers(request);
  log.info(`portal: P-${request.number} anotó ${fresh.map((r) => `${r.tag} (${r.state})`).join(', ') || 'su release'}${live ? `; está en ${live.tag}` : ''}`);

  return true;
}

const waiting = (r: PortalRequest) => WAITING.includes(r.status) && !r.deployed && (r.pr !== undefined || r.work !== undefined);

// The repos with a request whose change may be on its way out.
export async function releaseRepos(): Promise<string[]> {
  return [...new Set((await listRequests()).filter(waiting).map((r) => r.repo))];
}

// Every request of the active repo whose change may be on its way out, or
// out. Returns how many changed.
export async function syncRequestReleases(): Promise<number> {
  const repo = activeRepo().productRepo;
  const requests = (await listRequests()).filter((r) => r.repo === repo && waiting(r));
  let moved = 0;
  for (const request of requests) {
    try {
      if (await step(request)) moved++;
    } catch (error) {
      log.error(`portal: no se pudieron leer los releases del pedido P-${request.number}`, error);
    }
  }

  return moved;
}
