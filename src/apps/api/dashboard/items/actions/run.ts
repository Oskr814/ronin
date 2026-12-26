import { unblockStuckWrites } from '@domains/model/stuck-writes.js';
import { log } from '@platform/logger.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import type { Session } from '@domains/access/types.js';
import { codeOf, personIdentity } from '@platform/integrations/registry/code-of.js';
import { getDb } from '@platform/db/db.js';
import { createCommand, finishCommand, noteCommand, type Command } from '@platform/commands/store.js';
import { issueResource } from '@platform/locks/locks.js';
import { stuckScope } from '../detail.js';
import { closeIssueAs, commentOnIssueAs } from '../issue-writes.js';
import type { ActionView, ItemDetail, ItemRef, Wake } from '../types.js';
import { stopSpecOf } from '@apps/api/dashboard/spec/stop.js';
import { askRonin } from './ask.js';
import { checkBase } from './branches.js';
import { checkRun, type AskedRun } from './run-choice.js';
import { cancelRuns, closeWork, delegateIssue, pauseWork, unblockIssue } from './model.js';
import { ActionError, actionComment, MAX_TEXT, READ_ONLY_ISSUE } from './view.js';

// The PR's failed checks run again as the person, by the code contract
// (#970): how many runs went again. A host without its own CI
// (CodeCapabilities.ciJobs) has nothing to run again.
// With the link to the PR's checks, as GitHub shows them (its page, elsewhere).
export async function rerunAsPerson(session: Pick<Session, 'login'>, repo: string, prNumber: number): Promise<{ runs: number; url: string }> {
  const code = await codeOf(repo);
  const ci = code.code.ci;
  if (!ci) throw new ActionError('Este repositorio no vuelve a correr sus checks desde el tablero.');

  const ref = code.change(prNumber);
  const [as, change] = await Promise.all([personIdentity(session.login, code), code.code.getChange(ref)]);
  const runs = await ci.rerunFailedChecks(ref, as);

  return { runs, url: code.integration === 'github' ? `${change.url}/checks` : change.url };
}

// A comment of the person's on the item's issue or PR, by its number: on
// the PR by the code contract, on the issue by the issues contract (#970).
export type Post = (login: string, repo: string, number: number, body: string, on: 'issue' | 'pr') => Promise<{ url: string }>;

export const postAsPerson: Post = (login, repo, number, body, on) =>
  on === 'pr' ? commentOnPr({ login }, repo, number, body) : commentOnIssueAs(login, repo, number, body);

// What's asked: the action, and what it takes.
export interface AskedAction {
  id: string;
  text?: unknown;
  app?: unknown;
  // The branch Delegar a ronin starts from (#1040).
  base?: string;
  // The agent and level, or model, it runs with (#1137).
  run?: AskedRun;
  // A preview up brought up again from scratch (#1073).
  fresh?: boolean;
}

// Said to whoever asks for a preview that's up on the last commit (#1073).
const PREVIEW_UP = 'La preview ya está arriba en el último commit. Ajustar sus datos, o levantarla de cero, se pide en el chat.';

// Asked for a preview that's up without saying from scratch, its data
// stays (#1073): what's written goes to it, and with nothing written
// there's nothing to bring up. Another app, or one that couldn't follow the
// last commit, is brought up.
function askedPreview(actions: ActionView[], asked: ActionView, text: string, app: string): ActionView {
  if (!asked.rebuilds || (asked.apps && app !== asked.app)) return asked;

  const data = actions.find((a) => a.id === 'preview-data');
  if (text && data) return data;
  if (asked.rebuilds.current) throw new ActionError(PREVIEW_UP);

  return asked;
}

export interface RunActionDeps {
  wake?: Wake;
  post?: Post;
  close?: (login: string, repo: string, number: number) => Promise<{ url: string }>;
  rerun?: (session: Pick<Session, 'login'>, repo: string, prNumber: number) => Promise<{ runs: number; url: string }>;
}

// `actions`: what the item offers, from actionsOf, as its page shows it.
export async function runAction(
  entry: RepoEntry,
  ref: ItemRef,
  actions: ActionView[],
  session: Session,
  { id, text: rawText, app: rawApp, base: rawBase, run: rawRun, fresh }: AskedAction,
  { wake, post = postAsPerson, close = closeIssueAs, rerun = rerunAsPerson }: RunActionDeps = {},
): Promise<{ url?: string; command?: Command; existing?: boolean; runs?: number }> {
  const action = actions.find((a) => a.id === id);
  // What's decided on a PR runs in its own routes (decision.ts, files-actions.ts).
  if (!action || action.opens || action.place !== 'menu') throw new ActionError('Esa acción no está disponible para este ítem ahora.');
  let text = typeof rawText === 'string' ? rawText.trim().slice(0, MAX_TEXT) : '';
  if (action.text?.required && !text) throw new ActionError('Falta el texto.');
  if (!action.text && text) throw new ActionError('Esta acción no lleva texto.');
  const app = typeof rawApp === 'string' ? rawApp : '';
  if (action.apps && !action.apps.includes(app)) throw new ActionError(`Falta la aplicación: una de ${action.apps.join(', ')}.`);
  if (action.apps && action.id !== 'preview') text = text.replace(/\s+/g, ' ');

  // A work of another tracker without a PR (#501, §7): its writes, decided right here.
  if ((action.id === 'retry-writes' || action.id === 'discard-writes') && action.target === undefined) {
    const db = getDb();
    if (ref.kind !== 'work') throw new ActionError('Esa acción no está disponible para este ítem ahora.');
    const handled = await unblockStuckWrites(db, entry.productRepo, stuckScope(ref), action.id === 'retry-writes' ? 'retry' : 'discard', session.login);
    await (wake ?? (async () => {}))(entry.productRepo, [], ['issues']).catch((error) => log.error(`tablero: no se pudo despertar ${ref.id}`, error));
    log.info(`tablero: ${session.login} ${action.id === 'retry-writes' ? 'reintentó' : 'descartó'} ${handled} escritura(s) de ${ref.id}`);
    return {};
  }
  // Paused or resumed (#973), in the model and without a comment, on a work of any tracker.
  if (action.id === 'pause-work' || action.id === 'resume-work') {
    const target = action.target ?? (ref.kind === 'work' ? ref.tracker : undefined);
    if (target === undefined) throw new ActionError('Esa acción no está disponible para este ítem ahora.');
    const name = ref.kind === 'work' ? ref.key : `#${String(target)}`;
    const pause = action.id === 'pause-work' ? (text ? { reason: text } : {}) : null;
    await withActiveRepo(entry, () => pauseWork(target, session.login, name, pause));
    await (wake ?? (async () => {}))(entry.productRepo, typeof target === 'number' ? [issueResource(target)] : [], ['issues']).catch((error) =>
      log.error(`tablero: no se pudo despertar ${name}`, error),
    );
    log.info(`tablero: ${session.login} ${pause ? 'pausó' : 'reanudó'} ${name} en ${entry.productRepo}`);
    return {};
  }
  // What runs now, cut, and the work paused (#1192): the list only offers it while something runs.
  if (action.id === 'cancel-run') {
    const target = action.target ?? (ref.kind === 'work' ? ref.tracker : undefined);
    if (target === undefined || !action.runs?.length) throw new ActionError('Esa acción no está disponible para este ítem ahora.');
    const { runs } = action;
    const name = ref.kind === 'work' ? ref.key : `#${String(target)}`;
    await withActiveRepo(entry, () => cancelRuns(target, runs, session.login, name, text ? { reason: text } : {}));
    log.info(`tablero: ${session.login} canceló ${runs.join(', ')} de ${name} en ${entry.productRepo}`);
    return {};
  }
  if (action.direct && action.target !== undefined) {
    const asked = action.id === 'preview' && !fresh ? askedPreview(actions, action, text, app) : action;

    return askRonin(entry, { ...asked, target: action.target }, session.login, text, app, wake, ref, fresh);
  }
  // What's done to a work of another tracker (B5c): no number, no comment.
  if (action.target === undefined) {
    if (ref.kind !== 'work') throw new ActionError('Esa acción no está disponible para este ítem ahora.');
    if (action.id === 'unblock') {
      await withActiveRepo(entry, () => unblockIssue(ref.tracker, session.login, ref.key, text || undefined));
      log.info(`tablero: ${session.login} destrabó ${ref.id}`);
    } else if (action.id === 'finish-work' || action.id === 'discard-work') {
      await stopSpecOf(entry, ref, session.login);
      await withActiveRepo(entry, () => closeWork(ref.tracker, action.id === 'finish-work' ? 'done' : 'discarded', session.login, ref.key));
      log.info(`tablero: ${session.login} cerró ${ref.id} (${action.id})`);
    } else throw new ActionError('Esa acción no está disponible para este ítem ahora.');
    await (wake ?? (async () => {}))(entry.productRepo, [], ['issues']).catch((error) => log.error(`tablero: no se pudo despertar ${ref.id}`, error));
    return {};
  }
  const target = action.target;
  const on = target === (ref.kind === 'pr' ? ref.number : ref.pr) ? 'pr' : 'issue';
  if (action.id === 'assign') {
    const [base, run] = await Promise.all([checkBase(entry, rawBase), checkRun(entry.productRepo, rawRun)]);
    // The context alongside: it's on the issue before the wake, when ronin reads it.
    await Promise.all([text ? post(session.login, entry.productRepo, target, text, on) : null, delegateIssue(entry, target, session.login, base, run)]);
    await (wake ?? (async () => {}))(entry.productRepo, [issueResource(target)], ['assign', 'issues']).catch((error) =>
      log.error(`tablero: no se pudo despertar #${target}; lo toma el próximo tick`, error),
    );
    return {};
  }
  if (action.id === 'finish-work' || action.id === 'discard-work') {
    await stopSpecOf(entry, ref, session.login);
    // The reason first, so it's on the issue when it closes.
    const posted = text && !action.noComment ? await post(session.login, entry.productRepo, target, text, on) : undefined;
    await withActiveRepo(entry, () => closeWork(target, action.id === 'finish-work' ? 'done' : 'discarded', session.login, `#${target}`));
    await (wake ?? (async () => {}))(entry.productRepo, [issueResource(target)], ['issues']).catch((error) =>
      log.error(`tablero: no se pudo despertar #${target}`, error),
    );
    log.info(`tablero: ${session.login} cerró ${entry.productRepo}#${target} (${action.id})`);
    return posted ? { url: posted.url } : {};
  }
  if (action.id === 'rerun-checks') {
    const { runs, url } = await rerun(session, entry.productRepo, target);
    if (runs === 0) throw new ActionError('GitHub no tiene corridas fallidas de Actions en el último commit: el check que falla no es de Actions.');
    log.info(`tablero: ${session.login} relanzó ${runs} ${runs === 1 ? 'corrida' : 'corridas'} de ${entry.productRepo}#${target}`);
    return { url, runs };
  }
  if (action.id === 'close-issue') {
    await stopSpecOf(entry, ref, session.login);
    // The reason first, so it's on the issue when it closes.
    if (text) await post(session.login, entry.productRepo, target, text, on);
    const closed = await close(session.login, entry.productRepo, target);
    log.info(`tablero: ${session.login} cerró ${entry.productRepo}#${target}`);
    return closed;
  }
  if (action.id === 'unblock' && !text) {
    await withActiveRepo(entry, () => unblockIssue(target, session.login));
    log.info(`tablero: ${session.login} destrabó ${entry.productRepo}#${target}, sin respuesta`);
    return {};
  }
  const posted = await post(session.login, entry.productRepo, target, actionComment(action, text || undefined, app || undefined), on);
  log.info(`tablero: ${session.login} pidió ${action.id} en ${entry.productRepo}#${target} (${posted.url})`);
  // The answer is all the person writes; putting the issue back in the
  // pipeline is ronin's, as when someone moves the label by hand.
  if (action.id === 'unblock') await withActiveRepo(entry, () => unblockIssue(target, session.login));
  return { url: posted.url };
}

// The answers to the questions ronin left on an issue that isn't blocked
// (#661: a spike's, in its body): kept in ronin, never on GitHub, as a
// request already answered, so the next run on the issue reads them with
// what else was asked from the tablero (agent-task.ts's tableroContext). A
// blocked issue's go with Destrabar instead, which takes it up again.
export async function recordIssueAnswers(entry: RepoEntry, issueNumber: number, login: string, rawText: unknown): Promise<{ command: Command }> {
  const db = getDb();
  const text = typeof rawText === 'string' ? rawText.trim().slice(0, MAX_TEXT) : '';
  if (!text) throw new ActionError('Elige o escribe al menos una respuesta.');
  const { command } = await createCommand(db, { repo: entry.productRepo, number: issueNumber, kind: 'issue-answers', args: { text }, requestedBy: login });
  await noteCommand(db, command.id, 'Guardé tus respuestas: las lee la próxima corrida de este issue.');
  log.info(`tablero: ${login} respondió las preguntas de ${entry.productRepo}#${issueNumber} (comando ${command.id})`);
  return { command: (await finishCommand(db, command.id))! };
}

// A comment on the item's issue or PR (its tab's), as the person, from the
// box under its conversation: the same comment they'd leave on GitHub, and
// ronin reads it as such, when it takes the issue or when it's mentioned.
// On the PR by the code contract, on the issue by the issues contract (#970).
export async function runComment(
  entry: RepoEntry,
  detail: ItemDetail | undefined,
  session: Session,
  on: 'issue' | 'pr',
  rawText: unknown,
  post: Post = postAsPerson,
): Promise<{ url: string; number: number; comment: { author: string; body: string; createdAt: string; url: string } }> {
  const doc = on === 'issue' ? detail?.issue : detail?.pr;
  if (!doc) throw new ActionError(on === 'issue' ? 'Este ítem no tiene un issue.' : 'Este ítem no tiene un pull request.');
  if (doc.readOnly) throw new ActionError(READ_ONLY_ISSUE);
  const text = typeof rawText === 'string' ? rawText.trim().slice(0, MAX_TEXT) : '';
  if (!text) throw new ActionError('Falta el texto.');
  const posted = await post(session.login, entry.productRepo, doc.number, text, on);
  log.info(`tablero: ${session.login} comentó en ${entry.productRepo}#${doc.number} (${posted.url})`);
  // As the item's page shows it, for the dashboard's cache (items/routes.ts).
  return { url: posted.url, number: doc.number, comment: { author: session.login, body: text, createdAt: new Date().toISOString(), url: posted.url } };
}

async function commentOnPr(session: Pick<Session, 'login'>, repo: string, prNumber: number, text: string): Promise<{ url: string }> {
  const code = await codeOf(repo);
  const as = await personIdentity(session.login, code);
  const comment = await code.code.commentAs(code.change(prNumber), as, text);

  return { url: comment.url ?? '' };
}
