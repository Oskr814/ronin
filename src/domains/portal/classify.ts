import { join } from 'node:path';
import { isQuotaWait } from '@platform/quotas/gate.js';
import { waitForQuota } from './quota.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { portalTask } from './prompts.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { removeWorktreeDir } from '@platform/git/worktree.js';
import { getUser } from '@domains/access/accounts.js';
import type { PortalUser } from '@domains/access/types.js';
import { MAX_ROUNDS, parseQuestions, parseUnderstood } from './interview.js';
import { interviewMail, proposalMail, replyMail, understoodMail } from './mail.js';
import { handOverMail, sendPortalMails } from './notify.js';
import {
  addEvent,
  addRoninMessage,
  errorLine,
  getRequest,
  listRequests,
  MAX_PROTOTYPES,
  MAX_REPRODUCTIONS,
  proposalRounds,
  roundsSinceRedirect,
  TITLE_MAX,
  updateUnlessClosed,
  type Findings,
  type InterviewQuestion,
  type PortalRequest,
  type Understood,
  type Verdict,
} from './requests.js';
import { host } from '@platform/host/host.js';
import { resumable } from '@platform/agents/conversation/session.js';
import { SESSION_KIND } from './sessions.js';
import { conversationOf, stageImages } from './staged.js';
import { superseded } from './turn-context.js';
import { precedentsOf } from './precedents.js';
import { parseTechnical, proposalFacts, scopeOf, type ScopeReading, type TechnicalProposal } from '@platform/agents/scope.js';
import { readZones } from '@platform/agents/zones.js';
import { knowledgeForRun, parseLearned, saveLearned } from '../knowledge/knowledge.js';
import type { Learned } from '@domains/knowledge/types.js';

// ronin reads a portal request (#114) and does one of six things: asks the
// person something, answers them, or decides it's a small change (the
// prototype comes next, or the person decides on the proposal in words,
// #409), a reported error (reproducing it comes next, #137),
// one for the dev team, or one for the team that first needs the person's
// decisions — it interviews them (#225). A read-only agent decides; this writes the
// reply, so the person only ever sees what passes through here.

export const MAX_QUESTIONS = 3;
const MAX_MESSAGE = 3000;
const MAX_FIELD = 4000;

export type PortalAction = 'preguntar' | 'responder' | 'menor' | 'error' | 'grande' | 'entrevistar';
const ACTIONS: PortalAction[] = ['preguntar', 'responder', 'menor', 'error', 'grande', 'entrevistar'];

export interface PortalResult {
  accion: PortalAction;
  mensaje: string;
  titulo?: string;
  propuesta?: string;
  instruccion?: string;
  // menor: false when the proposal in words is enough to decide on, without
  // a prototype (#409).
  prototipo?: boolean;
  motivo?: string;
  resumen?: string;
  // error: the steps to reproduce it, as ronin understood them.
  pasos?: string;
  // menor: where in the code it found it, for the prototype (#411).
  hallazgos?: Findings;
  // entrevistar: the form's questions (#225).
  preguntas?: InterviewQuestion[];
  // grande, after an interview: what ronin understood, for the person to
  // confirm (#225).
  entendido?: Understood;
  // Any action: what it learned about the app, for its bitácora (#412).
  bitacora?: Learned;
  // menor, error, grande: what it plans to touch, before any code (#739),
  // and the scope the rules give it with the repo's zones (set by the
  // supervisor, never by the agent).
  technical?: TechnicalProposal;
  estimate?: ScopeReading;
}

const text = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
};

const MAX_FINDINGS = 15;

// Where the read found the change (#411): only what has a shape the
// prototype can use; nothing when none of it does.
export function parseFindings(value: unknown): Findings | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const findings: Findings = {};
  const screen = text(v.pantalla, 300);
  if (screen) findings.screen = screen;
  const endpoints = (Array.isArray(v.endpoints) ? v.endpoints : [])
    .map((e) => text(e, 200))
    .filter((e): e is string => Boolean(e))
    .slice(0, MAX_FINDINGS);
  if (endpoints.length) findings.endpoints = endpoints;
  const files = [];
  for (const item of Array.isArray(v.archivos) ? v.archivos : []) {
    if (typeof item !== 'object' || item === null) continue;
    const f = item as Record<string, unknown>;
    const path = text(f.ruta, 300);
    if (!path) continue;
    const lines = typeof f.lineas === 'number' ? String(f.lineas) : text(f.lineas, 40);
    const note = text(f.que, 300);
    files.push({ path, ...(lines ? { lines } : {}), ...(note ? { note } : {}) });
  }
  if (files.length) findings.files = files.slice(0, MAX_FINDINGS);
  return Object.keys(findings).length ? findings : undefined;
}

// What the agent wrote. A small change without what the prototype needs (its
// proposal, and its instruction unless it needs no prototype) or past the
// proposals allowed, an error without its steps or past the
// reproductions allowed, a question past the limit, or an interview without
// usable questions or past its rounds, goes to the team: never left
// half-decided.
export function parsePortalResult(raw: string, questionsAsked: number, proposalsShown = 0, reproductions = 0, interviewRounds = 0): PortalResult {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('el resultado no es un objeto JSON');
  const r = parsed as Record<string, unknown>;
  const mensaje = text(r.mensaje, MAX_MESSAGE);
  if (!mensaje) throw new Error('el resultado no trae "mensaje"');
  if (!ACTIONS.includes(r.accion as PortalAction)) throw new Error(`"accion" inválida: ${String(r.accion)}`);
  const result: PortalResult = { accion: r.accion as PortalAction, mensaje };
  for (const [key, max] of [
    ['titulo', TITLE_MAX],
    ['propuesta', MAX_FIELD],
    ['instruccion', MAX_FIELD],
    ['motivo', MAX_FIELD],
    ['resumen', MAX_FIELD],
    ['pasos', MAX_FIELD],
  ] as const) {
    const value = text(r[key], max);
    if (value) result[key] = value;
  }
  if (result.accion === 'menor' && r.prototipo === false) result.prototipo = false;
  const hallazgos = result.accion === 'menor' ? parseFindings(r.hallazgos) : undefined;
  if (hallazgos) result.hallazgos = hallazgos;
  const bitacora = parseLearned(r.bitacora);
  if (bitacora) result.bitacora = bitacora;
  const technical = ['menor', 'error', 'grande', 'entrevistar'].includes(result.accion) ? parseTechnical(r.technical) : null;
  if (technical) result.technical = technical;
  if (result.accion === 'menor' && (!result.propuesta || (!result.instruccion && result.prototipo !== false))) {
    return { ...result, accion: 'grande', motivo: result.motivo ?? 'No quedó claro qué cambiar.' };
  }
  if (result.accion === 'menor' && proposalsShown >= MAX_PROTOTYPES) {
    return {
      ...result,
      accion: 'grande',
      motivo: result.motivo ?? 'Pidió más ajustes de los que se pueden hacer aquí.',
      mensaje: 'Para dejarlo como lo necesitas hace falta que lo vea el equipo.',
    };
  }
  if (result.accion === 'error' && !result.pasos) {
    return { ...result, accion: 'grande', motivo: result.motivo ?? 'No quedó claro cómo reproducir el error.' };
  }
  if (result.accion === 'error' && reproductions >= MAX_REPRODUCTIONS) {
    return {
      ...result,
      accion: 'grande',
      motivo: result.motivo ?? 'No se pudo reproducir con datos de prueba.',
      mensaje: 'Para encontrar el error hace falta que lo vea el equipo de desarrollo.',
    };
  }
  if (result.accion === 'entrevistar') {
    const questions = parseQuestions(r.preguntas);
    if (!questions.length) return { ...result, accion: 'grande', motivo: result.motivo ?? 'No quedaron preguntas claras para la persona.' };
    if (interviewRounds >= MAX_ROUNDS)
      return { ...result, accion: 'grande', mensaje: 'Gracias por tus respuestas: con esto el equipo tiene lo que necesita para empezar.' };
    result.preguntas = questions;
  }
  if (result.accion === 'grande' && interviewRounds > 0) {
    const entendido = parseUnderstood(r.entendido);
    if (entendido) result.entendido = entendido;
  }
  if (result.accion === 'preguntar' && questionsAsked >= MAX_QUESTIONS) {
    return {
      ...result,
      accion: 'grande',
      motivo: result.motivo ?? 'Hicieron falta más datos de los que se pueden pedir aquí.',
      mensaje: 'Para entender bien lo que necesitas hace falta conversarlo con el equipo.',
    };
  }
  return result;
}

export const NEXT_STEP: Record<'menor' | 'otra' | 'error' | 'grande' | 'entrevistado', string> = {
  menor: 'Voy a armar un prototipo para que veas cómo quedaría antes de hacer el cambio. Te aviso aquí y por correo cuando esté listo.',
  otra: 'Voy a armar otro prototipo con tus ajustes. Te aviso aquí y por correo cuando esté listo.',
  error: 'Voy a intentar reproducirlo en una copia de la aplicación para ver qué pasa. Te aviso aquí y por correo.',
  grande: 'Se lo envié al equipo de desarrollo con tu descripción y tus imágenes. Te aviso por correo cuando esté resuelto.',
  entrevistado: 'Se lo envié al equipo de desarrollo con tu pedido, tus respuestas y tus imágenes. Te aviso por correo cuando esté resuelto.',
};

// After a proposal (a prototype, or in words only, #409): what the person
// can do with it, by how many they already saw (this one included).
export function decideHint(round: number, request: { inDashboard?: true; page?: boolean } = {}): string {
  const left = MAX_PROTOTYPES - round;
  if (request.inDashboard) {
    const change = left > 0 ? `escríbelo aquí (${left === 1 ? 'queda 1 ajuste' : `quedan ${left} ajustes`})` : '';
    const how = [request.page ? 'ábrelo con «Editar en vivo»' : '', change].filter(Boolean).join(' o ');

    return `Si te gusta, apruébalo. ${how ? `Si quieres cambiar algo, ${how}. ` : ''}Si no es lo que buscabas, elige «Pasarlo al equipo».`;
  }
  return left > 0
    ? `Si te gusta, apruébalo. Si quieres cambiar algo, escríbeme qué (${left === 1 ? 'queda 1 ajuste' : `quedan ${left} ajustes`}). Si no es lo que buscabas, elige «No me sirve» y se lo paso al equipo.`
    : 'Este es el último ajuste que puedo hacer aquí: si te gusta, apruébalo; si no, elige «No me sirve» y se lo paso al equipo.';
}

// The reply the person sees, and where the request goes.
export function applyResult(request: PortalRequest, result: PortalResult, now = new Date()): void {
  if (result.titulo && request.messages.filter((m) => m.from === 'ronin').length === 0) request.title = result.titulo;
  delete request.worker;
  // The latest technical proposal and its estimate (#739): the scope only
  // picks the path; the diff decides later.
  if (result.technical && result.estimate) request.technical = { proposal: result.technical, estimate: result.estimate, at: now.toISOString() };
  // An answer about the proposal on screen leaves it there to decide on.
  const onScreen = proposalRounds(request) > 0 && request.verdict?.kind === 'minor';
  if (result.accion === 'preguntar' || result.accion === 'responder') {
    addRoninMessage(request, result.mensaje, now);
    request.status = result.accion === 'preguntar' ? 'asking' : onScreen ? 'proposed' : 'answered';
    if (result.accion === 'preguntar') request.questions += 1;
    return;
  }
  if (result.accion === 'entrevistar') {
    // Big already: if the person skips the questions, it goes to the team
    // with this.
    request.verdict = {
      kind: 'big',
      summary: result.resumen ?? request.verdict?.summary ?? '',
      at: now.toISOString(),
      ...(result.motivo ? { reason: result.motivo } : {}),
    };
    const interview = (request.interview ??= { rounds: 0, corrections: 0 });
    interview.rounds += 1;
    request.status = 'interviewing';
    const id = addRoninMessage(request, result.mensaje, now);
    request.messages.find((m) => m.id === id)!.questions = result.preguntas;
    addEvent(request, { kind: 'interview', step: 'asked', round: interview.rounds }, now);
    return;
  }
  if (result.accion === 'error') {
    request.verdict = { kind: 'error', summary: result.resumen ?? '', at: now.toISOString() };
    // Asked again after a try: the earlier tries stay.
    request.bug = { steps: result.pasos ?? '', reproductions: request.bug?.reproductions ?? [] };
    request.status = 'reproducing';
    addEvent(request, { kind: 'classified', verdict: 'error' }, now);
    addRoninMessage(request, `${result.mensaje}\n\n${NEXT_STEP.error}`, now);
    return;
  }
  if (result.accion === 'grande' && result.entendido && request.interview?.rounds && !request.interview.skipped) {
    // After the interview: what ronin understood, for the person to confirm
    // before it goes to the team (interview.ts).
    request.verdict = {
      kind: 'big',
      summary: result.resumen ?? request.verdict?.summary ?? '',
      at: now.toISOString(),
      ...((result.motivo ?? request.verdict?.reason) ? { reason: result.motivo ?? request.verdict?.reason } : {}),
    };
    request.status = 'confirming';
    const id = addRoninMessage(request, result.mensaje, now);
    request.messages.find((m) => m.id === id)!.understood = result.entendido;
    addEvent(request, { kind: 'interview', step: 'summary', round: request.interview.rounds }, now);
    return;
  }
  const kind = result.accion === 'menor' ? 'minor' : 'big';
  const verdict: Verdict = { kind, summary: result.resumen ?? '', at: now.toISOString() };
  if (kind === 'minor') {
    verdict.proposal = result.propuesta;
    if (result.instruccion) verdict.instruction = result.instruccion;
    if (result.prototipo === false) verdict.prototype = false;
    if (result.hallazgos) verdict.findings = result.hallazgos;
  } else if (result.motivo) verdict.reason = result.motivo;
  const shown = roundsSinceRedirect(request);
  request.verdict = verdict;
  addEvent(request, { kind: 'classified', verdict: kind }, now);
  const proposal = kind === 'minor' ? `\n\nLa propuesta: ${result.propuesta}` : '';
  if (verdict.prototype === false) {
    // In words only (#409): the person decides on it now, as on a prototype.
    request.proposals = (request.proposals ?? 0) + 1;
    request.status = 'proposed';
    addRoninMessage(request, `${result.mensaje}${proposal}\n\n${decideHint(shown + 1, { inDashboard: request.inDashboard })}`, now);
    return;
  }
  request.status = kind;
  const next = kind === 'big' ? (request.interview?.rounds ? NEXT_STEP.entrevistado : NEXT_STEP.grande) : shown ? NEXT_STEP.otra : NEXT_STEP.menor;
  addRoninMessage(request, `${result.mensaje}${proposal}\n\n${next}`, now);
}

export const FAILED_REPLY = 'Tuve un problema al revisar tu pedido. Escríbeme de nuevo en unos minutos para que lo intente otra vez.';

// A detached checkout of the base branch, of its own: it leaves no branch
// behind, and two requests never share one.
async function checkout(n: number): Promise<string> {
  const repo = activeRepo();
  const dir = join(repo.worktreeBasePath, `portal-P-${n}`);
  if (await host().fs.exists(dir)) await removeWorktreeDir(dir, 'portal');
  await host().fs.mkdir(repo.worktreeBasePath, { recursive: true });
  await host()
    .exec('git', ['fetch', 'origin'], { cwd: repo.productRepoPath })
    .catch(() => {});
  await host().exec('git', ['worktree', 'add', '--detach', dir, repo.worktreeBaseRef ?? config.worktreeBaseRef], { cwd: repo.productRepoPath });
  return dir;
}

// The person hears back by email (they may have closed the page), except
// for a small change or an error: the next email is the prototype's, or the
// reproduction's. A big one's issue
// for the team comes next, in the same worker. `proposed`: ronin just
// proposed a small change in words only (#409).
async function notify(request: PortalRequest, user: PortalUser | undefined, proposed = false): Promise<void> {
  if (request.status === 'big') await handOverMail(request, user);
  else if (proposed) {
    if (user) await sendPortalMails(request, [proposalMail(request, user, config.portal.url)]);
  } else if (request.status === 'interviewing' || request.status === 'confirming') {
    if (user) await sendPortalMails(request, [(request.status === 'interviewing' ? interviewMail : understoodMail)(request, user, config.portal.url)]);
  } else if (request.status !== 'minor' && request.status !== 'reproducing' && user)
    await sendPortalMails(request, [replyMail(request, user, config.portal.url)]);
}

// `session`: the agent's, after a full read (#841), for the next to resume:
// it saw every message, its own answer included.
async function settle(n: number, result: PortalResult, session?: string): Promise<void> {
  const updated = await updateUnlessClosed(n, (r) => {
    applyResult(r, result);
    if (session) r.agent = { session, seen: r.messages.length };
  });
  if (!updated) {
    log.info(`portal: el pedido P-${n} se cerró mientras ronin lo leía`);
    return;
  }
  log.info(`portal: pedido P-${n} → ${result.accion}`);
  await notify(updated, await getUser(updated.userId), result.accion === 'menor' && updated.status === 'proposed');
}

// The person answered the interview or corrected its summary (#225), and
// ronin already analyzed the code: what comes next is read against that
// analysis, without a checkout, on a fast model.
export function isInterviewFollowUp(r: PortalRequest): boolean {
  const last = r.messages.at(-1);
  return (
    r.status === 'thinking' &&
    r.verdict?.kind === 'big' &&
    Boolean(r.verdict.summary) &&
    !r.interview?.skipped &&
    last?.from === 'person' &&
    Boolean(last.answers || last.correction)
  );
}

// Inside withActiveRepo, before the full read: true when it answered the
// person. False sends it on to classifyRequest — not a follow-up, the
// answers changed what the request is ("revisar"), or this read failed.
export async function followUpRequest(n: number): Promise<boolean> {
  const request = await getRequest(n);
  if (!request || !isInterviewFollowUp(request)) return false;
  const dir = join(activeRepo().worktreeBasePath, 'portal-request-out', `P-${n}-respuestas`);
  try {
    await host().fs.rm(dir, { recursive: true, force: true });
    await host().fs.mkdir(dir, { recursive: true });
    const outputPath = join(dir, 'result.json');
    await runAgentTask(
      portalTask({
        type: 'portal-interview',
        requestNumber: n,
        appName: request.app,
        conversation: await stageImages(conversationOf(request), dir),
        analysis: request.verdict!.summary,
        ...(request.verdict!.reason ? { reason: request.verdict!.reason } : {}),
        roundsLeft: Math.max(0, MAX_ROUNDS - (request.interview?.rounds ?? 0)),
        knowledge: await knowledgeForRun(request.app),
        dir,
        outputPath,
      }),
    );
    const raw = await host().fs.readFile(outputPath, 'utf8');
    const result =
      (JSON.parse(raw) as { accion?: unknown }).accion === 'revisar'
        ? undefined
        : parsePortalResult(raw, request.questions, 0, 0, request.interview?.rounds ?? 0);
    if (result?.accion !== 'grande' && result?.accion !== 'entrevistar') {
      log.info(`portal: con las respuestas, el pedido P-${n} necesita leer el código de nuevo`);
      return false;
    }
    await settle(n, result!);
    return true;
  } catch (error) {
    if (superseded()) return true;
    // The full read waits for the quota too, and says so.
    if (!isQuotaWait(error)) log.error(`portal: no se pudieron leer rápido las respuestas del pedido P-${n}; sigue la lectura completa`, error);
    return false;
  } finally {
    await host()
      .fs.rm(dir, { recursive: true, force: true })
      .catch(() => {});
  }
}

// Inside withActiveRepo, for a request that's 'thinking'. Never throws: a
// failure is answered to the person, who can write again.
export async function classifyRequest(n: number): Promise<void> {
  const request = await getRequest(n);
  if (!request || request.status !== 'thinking') return;
  const outDir = join(activeRepo().worktreeBasePath, 'portal-request-out', `P-${n}`);
  let dir: string | undefined;
  try {
    await host().fs.rm(outDir, { recursive: true, force: true });
    await host().fs.mkdir(outDir, { recursive: true });
    dir = await checkout(n);
    const outputPath = join(outDir, 'result.json');
    // The agent that read it before goes on (#841), told only what's new; without its session, a full read.
    const { kept, dir: sessionDir } = await resumable(SESSION_KIND, n, request.agent);
    let session: string | undefined;
    await runAgentTask(
      portalTask({
        type: 'portal-request',
        requestNumber: n,
        appName: request.app,
        conversation: await stageImages(conversationOf(request).slice(kept?.seen ?? 0), outDir),
        resumed: kept !== null,
        session: {
          resume: kept?.session ?? null,
          dir: sessionDir,
          onSession: async (id) => {
            session = id;
          },
        },
        questionsLeft: Math.max(0, MAX_QUESTIONS - request.questions),
        interviewRoundsLeft: Math.max(0, MAX_ROUNDS - (request.interview?.rounds ?? 0)),
        interviewed: (request.interview?.rounds ?? 0) > 0,
        prototypes: request.prototypes?.length ?? 0,
        proposals: request.proposals ?? 0,
        ...(request.verdict?.kind === 'minor' && request.verdict.prototype === false
          ? { proposal: request.verdict.proposal ?? '' }
          : request.verdict?.instruction
            ? { instruction: request.verdict.instruction }
            : {}),
        adjustmentsLeft: Math.max(0, MAX_PROTOTYPES - roundsSinceRedirect(request)),
        ...(request.bug ? { reproductions: request.bug.reproductions.map((t) => ({ reproduced: t.reproduced, summary: t.summary })) } : {}),
        reproductionsLeft: Math.max(0, MAX_REPRODUCTIONS - (request.bug?.reproductions.length ?? 0)),
        knowledge: await knowledgeForRun(request.app, outDir),
        precedents: precedentsOf(await listRequests(), { repo: request.repo, app: request.app, exclude: n }),
        ...(request.redirects?.length ? { teamApproach: { approach: request.redirects.at(-1)!.approach, by: request.redirects.at(-1)!.by } } : {}),
        checkoutDir: dir,
        outputPath,
      }),
    );
    const result = parsePortalResult(
      await host().fs.readFile(outputPath, 'utf8'),
      request.questions,
      roundsSinceRedirect(request),
      request.bug?.reproductions.length ?? 0,
      request.interview?.rounds ?? 0,
    );
    await saveLearned(request.app, result.bitacora);
    if (result.technical) result.estimate = scopeOf(proposalFacts(result.technical), await readZones(dir));
    await settle(n, result, session);
  } catch (error) {
    if (superseded()) return;
    // Without quota it isn't a failure: it waits, and the person hears when (#508).
    if (isQuotaWait(error)) {
      await waitForQuota(n, error).catch((e) => log.error(`portal: no se pudo dejar el pedido P-${n} esperando la cuota`, e));
      return;
    }
    log.error(`portal: no se pudo revisar el pedido P-${n}`, error);
    try {
      const failed = await updateUnlessClosed(n, (r) => {
        addEvent(r, { kind: 'failed', step: 'classify', error: errorLine(error) });
        addRoninMessage(r, FAILED_REPLY);
        // The proposal on screen, if any, is still there to decide on.
        r.status = proposalRounds(r) && r.verdict?.kind === 'minor' ? 'proposed' : 'asking';
        delete r.worker;
      });
      if (failed) await notify(failed, await getUser(failed.userId));
    } catch (e) {
      log.error(`portal: no se pudo guardar la falla del pedido P-${n}`, e);
    }
  } finally {
    if (dir) await removeWorktreeDir(dir, 'portal').catch(() => {});
    await host()
      .fs.rm(outDir, { recursive: true, force: true })
      .catch(() => {});
  }
}
