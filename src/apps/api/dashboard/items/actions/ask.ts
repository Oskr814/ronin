import { getDb } from '@platform/db/db.js';
import { createCommand, finishCommand, noteCommand, startCommand, type Command } from '@platform/commands/store.js';
import { unblockStuckWrites } from '@domains/model/stuck-writes.js';
import { log } from '@platform/logger.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { issueResource, prResource } from '@platform/locks/locks.js';
import { clearInternalReviewFailure } from '@platform/state/local-state.js';
import { launchConflictsWorker } from '@domains/develop/conflicts.js';
import { setAutoMerge } from '@domains/develop/auto-merge.js';
import { launchPreviewWorker } from '@domains/previews/preview.js';
import { refIssue, stuckScope } from '../detail.js';
import type { ItemRef, Wake, ActionView } from '../types.js';
import { unblockIssue } from './model.js';
import { stuckNote } from './parts.js';

// Asked straight to ronin: the command, and what answers it started with
// it, to answer there. A preview or resolving conflicts, in their worker;
// asked again while the first waits or runs, the first, with who asked for
// it. Auto-merge, here: it's a label and an answer.
export async function askRonin(
  entry: RepoEntry,
  action: ActionView & { target: number },
  login: string,
  text: string,
  app: string,
  wake?: Wake,
  ref?: ItemRef,
  fresh?: boolean,
): Promise<{ command: Command; existing: boolean }> {
  const db = getDb()!;
  const woken = (flows: string[], resources = [issueResource(action.target)]) =>
    (wake ?? (async () => {}))(entry.productRepo, resources, flows).catch((error) =>
      log.error(`tablero: no se pudo despertar #${action.target}; lo toma el próximo tick`, error),
    );
  // The internal review asked again (#491): its head is due again, and the
  // issue's flow, which runs it, is woken up.
  if (action.id === 'internal-review') {
    const { command } = await createCommand(db, { repo: entry.productRepo, number: action.target, kind: 'internal-review', requestedBy: login });
    await withActiveRepo(entry, () => clearInternalReviewFailure(action.target));
    await noteCommand(db, command.id, 'La review interna vuelve a correr en cuanto retome el issue. Si encuentra algo, lo arregla antes del merge.');
    const done = (await finishCommand(db, command.id))!;
    const issue = ref ? refIssue(ref) : undefined;
    await woken(['issues'], [...(issue !== undefined ? [issueResource(issue)] : []), prResource(action.target)]);
    log.info(`tablero: ${login} pidió la review interna de ${entry.productRepo}#${action.target} (comando ${command.id})`);
    return { command: done, existing: false };
  }
  // Writes that didn't go out (#501, §7), sent again or discarded as the
  // person, with what waited behind them going next.
  if (action.id === 'retry-writes' || action.id === 'discard-writes') {
    const retry = action.id === 'retry-writes';
    const { command } = await createCommand(db, { repo: entry.productRepo, number: action.target, kind: action.id, requestedBy: login });
    const scope = ref ? stuckScope(ref, [action.target]) : { numbers: [action.target] };
    const handled = await unblockStuckWrites(db, entry.productRepo, scope, retry ? 'retry' : 'discard', login);
    await noteCommand(db, command.id, stuckNote(handled, retry));
    const done = (await finishCommand(db, command.id))!;
    await woken(['issues']);
    log.info(`tablero: ${login} ${retry ? 'reintentó' : 'descartó'} ${handled} escritura(s) de ${entry.productRepo}#${action.target} (comando ${command.id})`);
    return { command: done, existing: false };
  }
  // The answer that unblocks an issue: kept for the agent that takes it up
  // again (agent-task.ts gives it what was asked from the tablero), and the
  // issue back in the pipeline, as when someone moves the label by hand.
  if (action.id === 'unblock') {
    const { command } = await createCommand(db, {
      repo: entry.productRepo,
      number: action.target,
      kind: 'unblock',
      args: text ? { text } : {},
      requestedBy: login,
    });
    await withActiveRepo(entry, () => unblockIssue(action.target, login));
    await noteCommand(db, command.id, text ? 'Destrabado: retomo el issue con tu respuesta.' : 'Destrabado: retomo el issue.');
    const done = (await finishCommand(db, command.id))!;
    await woken(['issues']);
    log.info(`tablero: ${login} destrabó ${entry.productRepo}#${action.target} (comando ${command.id})`);
    return { command: done, existing: false };
  }
  // A /spike, /spec, /prototype or /explore, read by the issue commands' flow as if it were written on the issue.
  if (action.id === 'spike' || action.id === 'spec' || action.id === 'prototype' || action.id === 'explore') {
    const { command, existing } = await createCommand(db, {
      repo: entry.productRepo,
      number: action.target,
      kind: action.id,
      args: { ...(app ? { app } : {}), ...(text ? { text } : {}) },
      requestedBy: login,
      dedupeKey: `${action.id}:${entry.productRepo}#${action.target}`,
    });
    if (!existing) await woken(['issue-commands']);
    log.info(`tablero: ${login} pidió ${action.id} en ${entry.productRepo}#${action.target} (comando ${command.id})`);
    return { command, existing };
  }
  if (action.id === 'auto-merge-on' || action.id === 'auto-merge-off')
    return { command: await autoMergeDirect(entry, action.target, login, action.id === 'auto-merge-on', wake), existing: false };
  if (action.id === 'resolve-conflicts') {
    const { command, existing } = await createCommand(db, {
      repo: entry.productRepo,
      number: action.target,
      kind: action.id,
      requestedBy: login,
      dedupeKey: `conflicts:${entry.productRepo}#${action.target}`,
    });
    if (!existing) launchConflictsWorker({ repo: entry.productRepo, prNumber: action.target, command: command.id });
    log.info(`tablero: ${login} pidió resolver los conflictos de ${entry.productRepo}#${action.target} (comando ${command.id})`);
    return { command, existing };
  }
  // The data of a preview up (#1073): each request on its own, one after the
  // other, so none is taken for one that's already going.
  if (action.id === 'preview-data') {
    const { command } = await createCommand(db, { repo: entry.productRepo, number: action.target, kind: action.id, args: { text }, requestedBy: login });
    launchPreviewWorker({ repo: entry.productRepo, prNumber: action.target, action: 'data', text, command: command.id });
    log.info(`tablero: ${login} pidió ajustar los datos de la preview de ${entry.productRepo}#${action.target} (comando ${command.id})`);
    return { command, existing: false };
  }
  const stop = action.id === 'preview-stop';
  const args = stop ? undefined : [app, text].filter(Boolean).join('\n\n') || undefined;
  const { command, existing } = await createCommand(db, {
    repo: entry.productRepo,
    number: action.target,
    kind: action.id,
    requestedBy: login,
    args: { ...(app ? { app } : {}), ...(text ? { text } : {}) },
    dedupeKey: `preview:${entry.productRepo}#${action.target}`,
  });
  if (existing) return { command, existing };
  launchPreviewWorker({
    repo: entry.productRepo,
    prNumber: action.target,
    ...(stop
      ? { action: 'stop' as const }
      : { action: 'up' as const, ...(args ? { args } : {}), by: login, ...(fresh || action.rebuilds ? { fresh: true } : {}) }),
    command: command.id,
  });
  log.info(`tablero: ${login} pidió ${action.id} en ${entry.productRepo}#${action.target} (comando ${command.id})`);
  return { command, existing };
}

// Auto-merge on or off, asked from the tablero (#446): in the model (#970),
// and the answer in the command — also after approving from the decision
// bar. It answers with the command running (#504): turning it on reads every
// open PR, 1 to 3 s, and an approval waited for it. The rest goes on here,
// and the page sees it end by the bus (the command's event). Turned on, the
// PR's auto-merge sweep runs now (`wake`): a PR already approved and green
// merges right then, as when its label woke it up (before #970).
const autoMerges = new Set<Promise<unknown>>();

export async function autoMergeDirect(entry: RepoEntry, prNumber: number, login: string, on: boolean, wake?: Wake): Promise<Command> {
  const db = getDb()!;
  const { command } = await createCommand(db, { repo: entry.productRepo, number: prNumber, kind: on ? 'auto-merge-on' : 'auto-merge-off', requestedBy: login });
  const started = (await startCommand(db, command.id)) ?? command;
  const going = (async () => {
    try {
      const { reply, refused } = await withActiveRepo(entry, () => setAutoMerge(prNumber, on ? 'on' : 'off', login));
      await noteCommand(db, command.id, reply);
      if (on && !refused && wake)
        await wake(entry.productRepo, [prResource(prNumber)], ['auto-merge']).catch((error) =>
          log.error(`tablero: no se pudo despertar el auto-merge de #${prNumber}; lo toma el próximo tick`, error),
        );
      log.info(`tablero: ${login} ${on ? 'activó' : 'desactivó'} el auto-merge de ${entry.productRepo}#${prNumber} (comando ${command.id})`);
      await finishCommand(db, command.id, refused ? { error: reply } : {});
    } catch (error) {
      log.error(`tablero: no se pudo cambiar el auto-merge de ${entry.productRepo}#${prNumber} (comando ${command.id})`, error);
      await finishCommand(db, command.id, { error: (error as Error).message }).catch(() => {});
    }
  })();
  autoMerges.add(going);
  void going.finally(() => autoMerges.delete(going));
  return started;
}

// For the tests: the auto-merges still going, ended.
export async function autoMergesSettled(): Promise<void> {
  await Promise.all([...autoMerges]);
}
