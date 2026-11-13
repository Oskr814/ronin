import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { githubFetch } from '@platform/github/rest.js';
import { OUT_OF_MINUTES } from '@platform/github/github.js';
import { log } from '@platform/logger.js';
import { getCiHosting, setCiHosting, type CiHostingState } from '@platform/state/local-state.js';
import { recordActionsExhausted } from '@platform/integrations/github/quota.js';
import { ciTurnsDir } from './turns.js';

// When a repo's Actions minutes run out (#474), GitHub fails its CI jobs
// without starting them, with a note on billing. Seeing one, the tick sets
// the repo's CI_RUNNER variable to the label of ronin's runner
// (docker/ci-runner), which the repo's workflows put in `runs-on`
// (`${{ vars.CI_RUNNER || 'ubuntu-latest' }}`), and runs those jobs again.
// On the 1st, when GitHub gives the minutes back, it deletes the variable:
// if they aren't back yet, the next failure sets it again, and a job GitHub
// doesn't start costs no minutes. Only for a repo the runner is registered
// for (runners.json, which the runner writes).

export const CI_VARIABLE = 'CI_RUNNER';
const LOOK_BACK_MS = 6 * 3_600_000;
const MAX_SEEN = 200;

interface Runner {
  repo: string;
  label: string;
}

export async function registeredRunners(dir = ciTurnsDir()): Promise<Runner[]> {
  try {
    return JSON.parse(await readFile(join(dir, 'runners.json'), 'utf8')) as Runner[];
  } catch {
    return [];
  }
}

const api = (path: string, req: { method?: string; body?: unknown } = {}) => githubFetch(path, { token: config.githubToken, ...req });

async function json<T>(path: string): Promise<T> {
  const response = await api(path);
  if (!response.ok) throw new Error(`GitHub respondió ${response.status} a ${path}`);
  return (await response.json()) as T;
}

interface Run {
  id: number;
  run_attempt: number;
  name: string;
}
interface Job {
  id: number;
  conclusion: string | null;
  steps?: unknown[];
}

// The repo's failed runs of the last hours whose failure was the minutes:
// a job failed without running a step, and its note speaks of billing.
// Each attempt is looked at once.
async function outOfMinutesRuns(repo: string, seen: string[], now: Date): Promise<{ runs: Run[]; looked: string[] }> {
  const since = new Date(now.getTime() - LOOK_BACK_MS).toISOString();
  const { workflow_runs: failed } = await json<{ workflow_runs: Run[] }>(`/repos/${repo}/actions/runs?status=failure&per_page=20&created=%3E%3D${since}`);
  const runs: Run[] = [];
  const looked: string[] = [];
  for (const run of failed) {
    const key = `${run.id}:${run.run_attempt}`;
    if (seen.includes(key)) continue;
    looked.push(key);
    const { jobs } = await json<{ jobs: Job[] }>(`/repos/${repo}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`);
    for (const job of jobs.filter((j) => j.conclusion === 'failure' && !j.steps?.length)) {
      const notes = await json<Array<{ message?: string }>>(`/repos/${repo}/check-runs/${job.id}/annotations`);
      if (notes.some((n) => OUT_OF_MINUTES.test(n.message ?? ''))) {
        runs.push(run);
        break;
      }
    }
  }
  return { runs, looked };
}

async function setVariable(repo: string, value: string): Promise<void> {
  const updated = await api(`/repos/${repo}/actions/variables/${CI_VARIABLE}`, { method: 'PATCH', body: { name: CI_VARIABLE, value } });
  if (updated.ok) return;
  if (updated.status !== 404) throw new Error(`GitHub respondió ${updated.status} al cambiar ${CI_VARIABLE} en ${repo}`);
  const created = await api(`/repos/${repo}/actions/variables`, { method: 'POST', body: { name: CI_VARIABLE, value } });
  if (!created.ok) throw new Error(`GitHub respondió ${created.status} al crear ${CI_VARIABLE} en ${repo}`);
}

async function deleteVariable(repo: string): Promise<void> {
  const response = await api(`/repos/${repo}/actions/variables/${CI_VARIABLE}`, { method: 'DELETE' });
  if (!response.ok && response.status !== 404) throw new Error(`GitHub respondió ${response.status} al borrar ${CI_VARIABLE} en ${repo}`);
}

const month = (iso: string | Date) => new Date(iso).toISOString().slice(0, 7);

// One pass of the tick, for the active repo.
export async function followCiQuota(now = new Date()): Promise<void> {
  const repo = activeRepo().productRepo;
  const runner = (await registeredRunners()).find((r) => r.repo.toLowerCase() === repo.toLowerCase());
  if (!runner) return;
  let state: CiHostingState = await getCiHosting();
  if (state.since && month(state.since) !== month(now)) {
    await deleteVariable(repo);
    log.info(`ci: empezó otro mes; el CI de ${repo} vuelve a los runners de GitHub`);
    state = { seen: state.seen };
    await setCiHosting(state);
  }
  const { runs, looked } = await outOfMinutesRuns(repo, state.seen, now);
  if (runs.length && !state.since) {
    await setVariable(repo, runner.label);
    log.info(`ci: ${repo} se quedó sin minutos de Actions; su CI corre en ronin (${CI_VARIABLE}=${runner.label}) hasta fin de mes`);
    state = { ...state, since: now.toISOString(), label: runner.label };
  }
  // Into the quota registry (#508): out until the month ends, with ronin's
  // runner taking the CI meanwhile.
  if (runs.length) await recordActionsExhausted(repo, { hostedBy: runner.label }, now);
  // Once per run: a run made with a workflow that doesn't read the variable
  // (one from before the change, sent again from GitHub's page) fails the
  // same way every time, and each new attempt would be sent again.
  const rerun = state.rerun ?? [];
  for (const run of runs) {
    if (rerun.includes(run.id)) {
      log.info(
        `ci: ${run.name} (${run.id}) volvió a fallar por los minutos; ya lo corrí de nuevo una vez y no lo repito: su workflow no pide el runner con ${CI_VARIABLE}`,
      );
      continue;
    }
    const response = await api(`/repos/${repo}/actions/runs/${run.id}/rerun-failed-jobs`, { method: 'POST' });
    if (response.ok) {
      rerun.push(run.id);
      log.info(`ci: vuelve a correr ${run.name} (${run.id}), que falló por los minutos`);
    } else log.error(`ci: GitHub respondió ${response.status} al volver a correr ${run.name} (${run.id})`);
  }
  if (looked.length || runs.length) await setCiHosting({ ...state, seen: [...state.seen, ...looked].slice(-MAX_SEEN), rerun: rerun.slice(-MAX_SEEN) });
}
