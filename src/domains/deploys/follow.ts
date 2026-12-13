import { getDb } from '@platform/db/db.js';
import type { CiRun } from '@platform/integrations/contract/code-ci.js';
import { log } from '@platform/logger.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { settleRelease } from '@domains/model/releases.js';
import { recordFoundReleases } from './deploy.js';
import { tagRuns } from './code-host.js';
import { announceUpdate } from './novedades/announce.js';
import { listDeploys, updateDeploy } from './store.js';
import type { DeployRecord } from './types.js';

// The tick, the workflow_run webhook and Despliegues while it's open (#158),
// inside withActiveRepo: follow the workflow runs of each release until
// they end — the ones ronin published and, since #462, the ones someone
// made on GitHub, which the tick finds. How it ended goes to the model
// (#838, change_releases), where the portal's requests read it; deployed,
// the people of its apps hear it's live — not for a pre-release, which
// goes somewhere else (QA). A failed one is still looked at while GitHub
// lets its runs be re-run: a re-run that goes, or ends well, changes its
// state as any run would.

// No run of the tag by then: the repo's workflow doesn't run on it.
export const NO_RUNS_AFTER_MS = 2 * 60 * 60_000;

// GitHub's limit to re-run a workflow run.
export const RERUN_WINDOW_MS = 30 * 24 * 60 * 60_000;

export function deployState(runs: CiRun[], ageMs: number): DeployRecord['state'] {
  if (!runs.length) return ageMs > NO_RUNS_AFTER_MS ? 'unknown' : 'running';
  if (runs.some((run) => run.state === 'pending')) return 'running';
  return runs.every((run) => run.state === 'success' || run.state === 'skipped') ? 'deployed' : 'failed';
}

// How a run ended, as the record keeps it: nothing while it goes.
const conclusionOf = (run: CiRun) => (run.state === 'pending' ? '' : run.state);

// How it ended, in the model; and, live, its people hear it.
async function tell(record: DeployRecord): Promise<void> {
  const state = record.state === 'running' ? 'published' : record.state === 'deployed' ? 'deployed' : 'failed';
  await settleRelease(getDb(), { repo: record.repo, tag: record.tag, state, endedAt: record.endedAt ?? null }).catch((error) =>
    log.error(`deploy: no se pudo anotar en el modelo cómo terminó ${record.tag}`, error),
  );
  if (record.state !== 'deployed' || record.prerelease) return;

  // The people of its apps hear it's live (#462), now or once its entry in
  // Novedades is written.
  await announceUpdate(record).catch((error) => log.error(`deploy: no se pudo anunciar ${record.tag}`, error));
}

// One deploy, to the state its runs say. Changed under the record's lock:
// only the call that changed it acts on it, whoever else looks at the same
// time. Returns the state it's in now.
export async function checkDeploy(record: DeployRecord, now = Date.now()): Promise<DeployRecord['state']> {
  const runs = (await tagRuns(record.tag)).filter((run) => run.headSha === record.sha);
  const state = deployState(runs, now - Date.parse(record.at));
  let changed = false;
  const after = await updateDeploy(record.repo, record.tag, (r) => {
    if (r.state === state) return;
    changed = true;
    r.state = state;
    if (state === 'running') delete r.endedAt;
    else r.endedAt = new Date(now).toISOString();
    r.runs = runs.map((run) => ({ name: run.name, conclusion: conclusionOf(run), url: run.url }));
  });
  if (!changed || !after) return after?.state ?? state;
  // A failed one's runs re-run: going again.
  if (state === 'running') log.info(`deploy: ${record.tag} de ${record.repo} se volvió a correr`);
  else log.info(`deploy: ${record.tag} de ${record.repo} terminó: ${state}`);
  if (state !== 'unknown') await tell(after);
  return state;
}

export async function followDeploys(now = Date.now()): Promise<void> {
  const repo = activeRepo().productRepo;
  await recordFoundReleases(now).catch((error) => log.error(`deploy: no se pudieron buscar los releases hechos fuera de ronin en ${repo}`, error));
  const followed = (d: DeployRecord) => d.state === 'running' || (d.state === 'failed' && now - Date.parse(d.endedAt ?? d.at) < RERUN_WINDOW_MS);
  const records = await listDeploys(repo);
  for (const record of records.filter(followed)) {
    try {
      await checkDeploy(record, now);
    } catch (error) {
      log.error(`deploy: no se pudo seguir el workflow de ${record.tag}`, error);
    }
  }
  // Live but not announced yet: waiting for its entry in Novedades (#462).
  // Past the wait, it goes without it.
  for (const record of records.filter(
    (d) => d.state === 'deployed' && !d.prerelease && !d.notifiedAt && now - Date.parse(d.endedAt ?? d.at) < ANNOUNCE_WITHIN_MS,
  )) {
    await announceUpdate(record, now).catch((error) => log.error(`deploy: no se pudo anunciar ${record.tag}`, error));
  }
}

// How long after its deploy an update is still announced: one that waited
// longer (ronin was down) isn't news anymore.
export const ANNOUNCE_WITHIN_MS = 24 * 60 * 60_000;
