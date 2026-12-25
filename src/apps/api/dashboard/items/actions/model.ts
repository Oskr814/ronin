import { adoptRepoIssue } from '@domains/model/tracker-work.js';
import { delegateWork } from '@domains/model/resume.js';
import { modelWrites } from '@domains/model/writes.js';
import type { RunChoice } from '@domains/model/work-run.js';
import type { ClosedAs, WorkTarget } from '@domains/model/types.js';
import { InvalidMoveError } from '@domains/model/work/states.js';
import { askCancel } from '@platform/agents/runs-store.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { getDb } from '@platform/db/db.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { ActionError } from './view.js';

// What an action writes in the model: unblocking, closing and delegating a work.

// Back in the pipeline, in the model (#501, plan B, B2c): the block
// resolves with who did it, the work is in progress again, and the tracker
// follows by the outbox.
// `answer`: what the person answered, for a work without an issue on GitHub
// (#1189): the next run reads it from the model.
export async function unblockIssue(target: WorkTarget, login: string, name = `#${String(target)}`, answer?: string): Promise<void> {
  try {
    await modelWrites('dashboard').unblock(target, login, ...(answer ? [answer] : []));
  } catch (error) {
    log.error(`tablero: no se pudo destrabar ${name} en el modelo`, error);
    throw new ActionError(`No se pudo destrabar ${name}: el modelo no lo anotó. Vuelve a intentarlo.`);
  }
}

// Closed by a person (B5c): done or discarded in the model, and the tracker
// reflects it. One that didn't start yet can't be done.
export async function closeWork(target: WorkTarget, as: ClosedAs, login: string, name: string): Promise<void> {
  try {
    await modelWrites('dashboard').close(target, as, login);
  } catch (error) {
    if (error instanceof InvalidMoveError)
      throw new ActionError(as === 'done' ? `${name} todavía no empezó: no se puede marcar como hecho. Se puede descartar.` : `${name} ya está cerrado.`);
    log.error(`tablero: no se pudo cerrar ${name} en el modelo`, error);
    throw new ActionError(`No se pudo cerrar ${name}: el modelo no lo anotó. Vuelve a intentarlo.`);
  }
}

// Paused by a person, with why, or resumed: null (#973). The tick starts
// nothing of it meanwhile (domains/develop/planner/decide.ts).
export async function pauseWork(target: WorkTarget, login: string, name: string, pause: { reason?: string } | null): Promise<void> {
  try {
    await modelWrites('dashboard').pause(target, login, pause);
  } catch (error) {
    log.error(`tablero: no se pudo ${pause ? 'pausar' : 'reanudar'} ${name} en el modelo`, error);
    throw new ActionError(`No se pudo ${pause ? 'pausar' : 'reanudar'} ${name}: el modelo no lo anotó. Vuelve a intentarlo.`);
  }
}

// What runs now for a work, cancelled by a person (#1192). Paused first, so
// that nothing starts in its place; one paused already keeps who paused it
// and why. The run's own process sees it and cuts its agent (agents/cancel.ts).
export async function cancelRuns(target: WorkTarget, runs: string[], login: string, name: string, pause: { reason?: string }): Promise<void> {
  const already = await modelWrites('dashboard')
    .paused(target)
    .catch(() => null);
  if (!already) await pauseWork(target, login, name, pause);

  try {
    await askCancel(getDb(), runs, login);
  } catch (error) {
    log.error(`tablero: no se pudo cancelar la corrida de ${name}`, error);
    throw new ActionError(`No se pudo cancelar la corrida de ${name}, que queda pausado. Vuelve a intentarlo.`);
  }
}

// Delegated to ronin (#503; in every mode since B5c): ready in the model,
// and assigned to ronin's account where it has one to assign
// (ModelWrites.delegate). The issue enters the model if it isn't there
// (adoptRepoIssue, #838), and its work goes to ready: the next pass starts
// it (discoverDelegatedIssues) as a work of its own fix, since it didn't
// come from a spec. No label goes on it (#970).
export async function delegateIssue(entry: RepoEntry, issue: number, login: string, base?: string, run?: RunChoice): Promise<void> {
  const db = getDb();

  await withActiveRepo(entry, async () => {
    try {
      await adoptRepoIssue(db, entry.productRepo, issue, { by: login });
      const opts = { ...(base ? { base } : {}), ...(run ? { run } : {}) };
      await delegateWork(db, modelWrites('dashboard'), entry.productRepo, issue, login, opts);
    } catch (error) {
      if (error instanceof DomainError) throw error;
      log.error(`tablero: no se pudo delegar #${issue} en el modelo`, error);
      throw new ActionError(`No se pudo delegar #${issue}: el modelo no lo tiene. Vuelve a intentarlo.`);
    }
  });
  log.info(`tablero: ${login} le delegó ${entry.productRepo}#${issue} a ronin${base ? `, sobre ${base}` : ''}`);
}
