import { ActionRefused } from '@platform/actions/catalog.js';
import { asAgent } from '@platform/agents/agent-user.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { loadRepos } from '@platform/config/repos.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { maskCredentials } from '@platform/mask-credentials.js';
import { can, teamAccess } from '@domains/access/team.js';
import { appRerun, checkoutAgent, restartCode, stepsToResume } from '@domains/runtime/app.js';
import { APP_MANIFEST_FILE, parseAppManifest, stepsToRerun } from '@domains/runtime/manifest.js';
import { readPreviewVars } from '@domains/runtime/preview-vars.js';
import type { PreviewState } from '../types.js';
import { acquirePreviewLock, releasePreviewLock } from './dirs.js';
import { failureLogs } from './repair.js';
import { patchPreview, previewManifestPath, readPreviewOf } from './state.js';

// A preview up, started again from the chat (#1447), for a change its app
// doesn't reload on its own: on the same ports and data, with what the
// workshop has now, sent or not. The commit the preview says it's at stays:
// once the changes are sent, the update runs its steps for them again.

// Under the two minutes the agent's shell gives a command: a restart that
// takes longer goes on, and the next call waits for the same one.
const WAIT_MS = 100_000;

export type RestartAnswer = { status: 'up' } | { status: 'failed'; error: string; log: string } | { status: 'running' };

// What the workshop has that the commit the preview came up at doesn't:
// commits not sent, edits not committed and new files. Null when they can't
// be compared (its commit is gone).
async function changedInWorkshop(dir: string, sha: string): Promise<string[] | null> {
  const agent = await checkoutAgent(dir);
  const at = { cwd: dir, maxBuffer: 16 * 1024 * 1024 };
  const as = agent ? asAgent(agent, at) : at;
  try {
    const listed = await Promise.all([
      host().exec('git', ['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', sha, '--'], as),
      host().exec('git', ['ls-files', '--others', '--exclude-standard', '-z'], as),
    ]);

    return listed.flatMap(({ stdout }) => stdout.split('\0').filter(Boolean));
  } catch (error) {
    log.error(`preview: no se pudo comparar ${dir} con ${sha.slice(0, 7)}, corren todos los pasos que se repiten`, error);

    return null;
  }
}

async function restart(state: PreviewState): Promise<void> {
  const app = parseAppManifest(await host().fs.readFile(await previewManifestPath(state.dir), 'utf8')).apps[state.appName];
  if (!app) throw new Error(`el ${APP_MANIFEST_FILE} ya no define la aplicación "${state.appName}"`);

  const changed = await changedInWorkshop(state.dir, state.sha);
  const steps = changed ? (stepsToRerun(app, changed) ?? []) : app.steps.filter((step) => step.rerunOn);
  const { vars, version } = await readPreviewVars(state.prNumber);
  const services = await restartCode(state.dir, changed ?? []);
  await appRerun(state.dir, app, stepsToResume(app, steps), vars);
  await patchPreview(state.prNumber, { varsVersion: version }, ['crashed']);
  log.info(`preview pull request #${state.prNumber}: reiniciada desde el chat${services.length ? ` (${services.join(', ')})` : ''}`);
}

async function restarted(prNumber: number): Promise<RestartAnswer> {
  // tone: keep, an answer to the agent.
  if (!(await acquirePreviewLock(prNumber))) throw new ActionRefused('ronin ya está trabajando en esta preview: vuelve a pedirlo cuando termine');

  try {
    const state = await readPreviewOf(prNumber);
    // tone: keep, an answer to the agent.
    if (state?.status !== 'up') throw new ActionRefused('la preview no está arriba: primero se levanta con preview.up');

    try {
      await restart(state);

      return { status: 'up' };
    } catch (error) {
      log.error(`preview pull request #${prNumber}: no se pudo reiniciar desde el chat`, error);
      const { vars } = await readPreviewVars(prNumber);

      return { status: 'failed', error: maskCredentials((error as Error).message).slice(0, 2_000), log: maskCredentials(await failureLogs(state.dir, vars)) };
    }
  } finally {
    await releasePreviewLock(prNumber);
  }
}

interface Going {
  turn: number | null;
  result: Promise<RestartAnswer>;
  over: boolean;
}

// The restarts of this session, by preview, until their answer is heard.
const going = new Map<string, Going>();

// `preview.restart`, asked by `by` in the message `turn`. Whether they may
// is read now, as exec.ts does.
export async function restartForChat(prNumber: number, by: string, turn: number | null, waitMs = WAIT_MS): Promise<RestartAnswer> {
  const repo = activeRepo().productRepo;
  const access = await teamAccess({ login: by }, await loadRepos());
  // tone: keep, an answer to the agent.
  if (!can(access, repo, 'acciones')) throw new ActionRefused('quien te escribió no tiene permiso de acciones en este repositorio');

  const key = `${repo}#${prNumber}`;
  let mine = going.get(key);
  // One that ended in an earlier turn, unheard, doesn't have this one's changes.
  if (!mine || (mine.over && mine.turn !== turn)) {
    const started: Going = { turn, over: false, result: restarted(prNumber).finally(() => (started.over = true)) };
    // Refused with nobody waiting: the next call hears it.
    started.result.catch(() => {});
    going.set(key, started);
    mine = started;
  }

  let timer: NodeJS.Timeout | undefined;
  const later = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), waitMs)));
  try {
    const answer = await Promise.race([mine.result, later]);
    if (!answer) return { status: 'running' };

    going.delete(key);

    return answer;
  } catch (error) {
    going.delete(key);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
