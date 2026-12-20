import { stagedRef } from '@platform/actions/executors.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { notifyBlocker } from '@platform/notify/notifier.js';
import { dropStaged, stagedFor, type StagedChange } from '@domains/model/staged.js';
import { modelWrites } from '@domains/model/writes.js';
import type { TrackingIssue } from '@domains/model/types.js';
import { setState, targetOf } from '../work.js';

// ronin publishes what a task's run staged (#1220): the branch, pushed
// leased on what it had when the run started, and the pull request opened
// as the run would have. Without a pull request asked for, only the branch,
// as a run that pushed and stopped left it before. What the repository
// refuses blocks the work, with why: a person has to do something.

const nameOf = (issue: TrackingIssue) => (issue.number !== null ? `#${issue.number}` : (issue.work?.key ?? 'el trabajo'));

// Every task of the work with something staged, in order. False when one
// couldn't go: the work is blocked.
export async function publishWork(issue: TrackingIssue): Promise<boolean> {
  for (const staged of await stagedFor(getDb(), activeRepo().productRepo, targetOf(issue))) {
    if (!(await publishStaged(issue, staged))) return false;
  }

  return true;
}

export async function publishStaged(issue: TrackingIssue, staged: StagedChange): Promise<boolean> {
  const git = async (args: string[]) => (await host().exec('git', args, { cwd: activeRepo().productRepoPath })).stdout.trim();
  const branch = staged.branch;
  // Pushed before, by a pass cut before it opened the pull request: it goes on from there.
  const remote = (await git(['ls-remote', 'origin', `refs/heads/${branch}`])).split(/\s+/)[0] ?? '';
  if (remote !== staged.sha) {
    try {
      await git(['push', `--force-with-lease=refs/heads/${branch}:${staged.lease ?? ''}`, 'origin', `${staged.sha}:refs/heads/${branch}`]);
    } catch (error) {
      const why = refusal(String((error as { stderr?: string }).stderr ?? error));
      log.info(`${nameOf(issue)}: no se pudo publicar la parte ${staged.position} (${why})`);
      await notifyBlocker({
        issueUrl: issue.url,
        reason: 'Falta que alguien haga algo para seguir con este issue',
        cause: 'needs_info',
        waitingFor: 'task',
        excerpt: `No se pudo subir la rama ${branch}: ${why}`,
      });
      await setState(targetOf(issue), 'blocked');
      return false;
    }
  }

  if (staged.title !== null) {
    const opened = await modelWrites().openChange(targetOf(issue), staged.position - 1, {
      branch,
      base: staged.base,
      title: staged.title,
      body: staged.body ?? '',
      draft: false,
      closes: staged.closes,
    });
    log.info(`${nameOf(issue)}: publicada la parte ${staged.position} como #${opened.number}`);
  } else log.info(`${nameOf(issue)}: subida la rama de la parte ${staged.position}, sin pull request pedido`);

  await git(['update-ref', '-d', stagedRef(branch)]).catch(() => {});
  await dropStaged(getDb(), staged.taskId);

  return true;
}

// What the repository said, for a person.
export function refusal(stderr: string): string {
  if (/\[rejected\]|stale info/i.test(stderr)) return 'alguien subió otros commits a la rama mientras ronin trabajaba, y no se subió nada';
  const remote = /\[remote rejected\][^\n]*/i.exec(stderr);
  if (!remote) return stderr.trim().split('\n').at(-1) ?? 'el repositorio no la aceptó';
  const reason = /\((.+)\)\s*$/.exec(remote[0])?.[1]?.trim() ?? 'sin motivo';
  if (/workflows?`? (scope|permission)/i.test(reason)) return `el token de ronin no tiene permiso para cambiar .github/workflows/ (${reason})`;

  return `el repositorio la rechazó (${reason})`;
}
