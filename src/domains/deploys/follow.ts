import { config } from '@platform/config/config.js';
import { getPullRequestStatus, listTagRuns, type WorkflowRun } from '@platform/github/github.js';
import { closingRefs } from '@platform/github/pr-body.js';
import { log } from '@platform/logger.js';
import { activeRepo, withActiveRepo } from '@platform/agents/repo-context.js';
import { getUser } from '../portal/accounts.js';
import { deployedMail } from '../portal/mail.js';
import { sendRequestsMail } from '../portal/notify.js';
import { addEvent, listRequests, updateRequest, type PortalRequest } from '../portal/requests.js';
import { recordFoundReleases } from './deploy.js';
import { listDeploys, updateDeploy, type DeployRecord } from './store.js';

// The tick and the workflow_run webhook (#158), inside withActiveRepo:
// follows the workflow runs of each release until they end — the ones
// ronin published and, since #462, the ones someone made on GitHub, which
// the tick finds. A deploy ronin publishes is also followed right away, in
// the process that published it (followSoon), so its people hear it's live
// within a minute, not at the next tick. Deployed, the portal requests it
// carried get it in their activity, and their people hear their change is
// in the app — not for a pre-release, which goes somewhere else (QA). A
// failed one is still looked at while GitHub lets its runs be re-run: a
// re-run that goes, or ends well, changes its state as any run would.

// No run of the tag by then: the repo's workflow doesn't run on it.
export const NO_RUNS_AFTER_MS = 2 * 60 * 60_000;

// GitHub's limit to re-run a workflow run.
export const RERUN_WINDOW_MS = 30 * 24 * 60 * 60_000;

const OK = ['success', 'skipped', 'neutral'];

export function deployState(runs: WorkflowRun[], ageMs: number): DeployRecord['state'] {
  if (!runs.length) return ageMs > NO_RUNS_AFTER_MS ? 'unknown' : 'running';
  if (runs.some((run) => run.status !== 'completed')) return 'running';
  return runs.every((run) => OK.includes(run.conclusion)) ? 'deployed' : 'failed';
}

// The big requests (#462) a deployed release finished: closed as done, not
// deployed yet, and implemented by one of its PRs — a slice ("Parte de #N")
// or the one that closed their issue. Matched now, not when the release was
// planned: their issue closes a moment after its last PR merges.
async function finishedBigRequests(record: DeployRecord): Promise<PortalRequest[]> {
  const repo = activeRepo().productRepo;
  const waiting = (await listRequests()).filter((r) => r.repo === repo && r.issue && (r.status === 'resolved' || r.status === 'done') && !r.deployed && !record.pedidos.includes(r.number));
  if (!waiting.length) return [];
  const issues = new Set<number>();
  for (const pr of record.changes.flatMap((c) => (c.pr ? [c.pr] : []))) {
    const body = await getPullRequestStatus(pr).then((p) => p.body ?? '', () => '');
    for (const ref of closingRefs(body)) if (/^#\d+$/.test(ref)) issues.add(Number(ref.slice(1)));
    for (const m of body.matchAll(/\bParte de #(\d+)\b/gi)) issues.add(Number(m[1]));
  }
  return waiting.filter((r) => issues.has(r.issue!.number));
}

// Whoever sets notifiedAt sends the emails: the follower and the tick may
// both see the same deploy end.
async function claimNotice(record: DeployRecord): Promise<boolean> {
  let claimed = false;
  await updateDeploy(record.repo, record.tag, (r) => {
    if (r.notifiedAt) return;
    r.notifiedAt = new Date().toISOString();
    claimed = true;
  });
  return claimed;
}

async function tellRequests(record: DeployRecord, state: 'deployed' | 'failed'): Promise<void> {
  const big = state === 'deployed' && !record.prerelease
    ? await finishedBigRequests(record).catch((error) => (log.error(`deploy: no se pudieron buscar los pedidos grandes de ${record.tag}`, error), []))
    : [];
  const told: PortalRequest[] = [];
  for (const n of [...record.pedidos, ...big.map((r) => r.number)]) {
    try {
      told.push(await updateRequest(n, (r) => {
        addEvent(r, { kind: 'deploy', tag: record.tag, state, prerelease: record.prerelease });
        if (state === 'deployed' && !record.prerelease) r.deployed = { tag: record.tag, at: record.endedAt ?? new Date().toISOString() };
        return r;
      }));
    } catch (error) {
      log.error(`deploy: no se pudo anotar ${record.tag} en el pedido P-${n}`, error);
    }
  }
  if (state !== 'deployed' || record.prerelease) return;
  if (!(await claimNotice(record))) return;
  // One mail per person, with every request of theirs the release carried.
  const byPerson = new Map<string, PortalRequest[]>();
  for (const request of told) byPerson.set(request.userId, [...(byPerson.get(request.userId) ?? []), request]);
  for (const [userId, requests] of byPerson) {
    try {
      const user = await getUser(userId);
      if (user) await sendRequestsMail(requests, deployedMail(requests, user, config.portal.url));
    } catch (error) {
      log.error(`deploy: no se pudo avisar ${record.tag} a los pedidos ${requests.map((r) => `P-${r.number}`).join(', ')}`, error);
    }
  }
}

// One deploy, to the state its runs say. Changed under the record's lock:
// only the call that changed it acts on it, whoever else looks at the same
// time. Returns the state it's in now.
export async function checkDeploy(record: DeployRecord, now = Date.now()): Promise<DeployRecord['state']> {
  const runs = (await listTagRuns(record.tag)).filter((run) => run.headSha === record.sha);
  const state = deployState(runs, now - Date.parse(record.at));
  let changed = false;
  const after = await updateDeploy(record.repo, record.tag, (r) => {
    if (r.state === state) return;
    changed = true;
    r.state = state;
    if (state === 'running') delete r.endedAt;
    else r.endedAt = new Date(now).toISOString();
    r.runs = runs.map((run) => ({ name: run.workflowName, conclusion: run.conclusion, url: run.url }));
  });
  if (!changed || !after) return after?.state ?? state;
  // A failed one's runs re-run: going again.
  if (state === 'running') log.info(`deploy: ${record.tag} de ${record.repo} se volvió a correr`);
  else log.info(`deploy: ${record.tag} de ${record.repo} terminó: ${state}`);
  if (state === 'deployed' || state === 'failed') await tellRequests(after, state);
  return state;
}

export async function followDeploys(now = Date.now()): Promise<void> {
  const repo = activeRepo().productRepo;
  await recordFoundReleases(now).catch((error) => log.error(`deploy: no se pudieron buscar los releases hechos fuera de ronin en ${repo}`, error));
  const followed = (d: DeployRecord) => d.state === 'running' || (d.state === 'failed' && now - Date.parse(d.endedAt ?? d.at) < RERUN_WINDOW_MS);
  for (const record of (await listDeploys(repo)).filter(followed)) {
    try {
      await checkDeploy(record, now);
    } catch (error) {
      log.error(`deploy: no se pudo seguir el workflow de ${record.tag}`, error);
    }
  }
}

// How often and for how long a deploy just published is looked at, in the
// process that published it. Past that, or if the process restarts, the
// tick goes on with it.
export const SOON = { everyMs: 20_000, forMs: 60 * 60_000 };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Follows a deploy ronin just published until its workflow ends, and tells
// its people as soon as it's live (#462). Never awaited by who publishes:
// it goes on its own, and only logs what fails.
export function followSoon(record: DeployRecord, opts: { everyMs?: number; forMs?: number; wait?: (ms: number) => Promise<unknown> } = {}): Promise<void> {
  const { everyMs = SOON.everyMs, forMs = SOON.forMs, wait = sleep } = opts;
  const repo = activeRepo();
  return withActiveRepo(repo, async () => {
    const until = Date.now() + forMs;
    while (Date.now() < until) {
      await wait(everyMs);
      try {
        if ((await checkDeploy(record)) !== 'running') return;
      } catch (error) {
        log.error(`deploy: no se pudo seguir ${record.tag} de ${record.repo}`, error);
      }
    }
  });
}
