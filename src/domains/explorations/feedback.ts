import { join } from 'node:path';
import { isProcessed } from '@platform/state/processed-comments.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { queueExplorationProject } from '@platform/linear/linear-assign.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { listIssueComments, type Comment, type PullRequestStatus } from '@platform/github/github.js';
import { replyToAsker } from '@platform/commands/mentions.js';
import { host } from '@platform/host/host.js';
import { mentionsHandle } from '../commands/index.js';
import { explorationTask, type FindingFeedback, type FindingSummary, type GeneralFeedback } from './prompts.js';
import { appendKnowledge, findingFileName, issueRef, loadMemory, memoryDirFor, parseFinding, serializeFinding, type IssueId } from './memory.js';
import { explorationOutDir } from './inventory.js';
import { appsWithMemory, commitAndPush, ensureBatchWorktree, explorationBranch, upsertExplorationPr } from './pr.js';
import { closeExplorationIssue, openExplorationIssue } from './tracker.js';
import { clip, LIMITS, replaceProposal } from './output.js';
import { feedbackCommitChange, type FeedbackChange } from './commit-changes.js';
import { before, clean, developRequest, doneWith, FINDING_PATH_RE, isBot, isCommand, type FichaComment } from './comments.js';

// The reviewers' comments on the open exploration PR, applied: reject,
// edit, add to the knowledge, open a follow-up issue. Redoing an after image
// goes back to the worker.

interface PendingFeedback {
  commentId: number;
  // Asked from the tablero (#446).
  command?: boolean;
  app: string;
  findingId: string;
  // Who wrote it: who the finding's decision is recorded under.
  author: string;
  body: string;
  conversacion: NonNullable<FindingFeedback['conversacion']>;
}

// A new comment on a finding file is feedback; inside a thread, a reply is
// only when it mentions ronin — people also talk among themselves there.
async function pendingFeedback(comments: FichaComment[]): Promise<PendingFeedback[]> {
  const rootOf = (c: { id: number; inReplyToId?: number }) => c.inReplyToId ?? c.id;
  const findingOf = (path: string) => path.match(FINDING_PATH_RE);
  const result: PendingFeedback[] = [];
  for (const c of comments) {
    if (isBot(c.authorLogin) || !c.authorLogin) continue;
    if (c.inReplyToId && !mentionsHandle(c.body, config.githubLogin)) continue;
    // Sending it to development is the code's (developNow), not the agent's.
    if (!c.inReplyToId && developRequest(c.body) !== null) continue;
    const match = findingOf(c.path);
    if (!match) continue;
    if (!isCommand(c) && (await isProcessed({ ...c, kind: 'review' }))) continue;
    // Matched by app and id, not path: an edited title renames the file.
    const conversacion = comments
      .filter((o) => before(o, c) && findingOf(o.path)?.[1] === match[1] && findingOf(o.path)?.[2] === match[2])
      .sort((a, b) => (a.createdAt && b.createdAt ? a.createdAt.localeCompare(b.createdAt) : a.id - b.id))
      .map((o) => ({ autor: isBot(o.authorLogin) ? ('ronin' as const) : ('persona' as const), texto: o.body, mismoHilo: rootOf(o) === rootOf(c) }));
    result.push({
      commentId: c.id,
      app: match[1],
      findingId: match[2],
      author: c.authorLogin,
      body: c.body,
      conversacion,
      ...(isCommand(c) ? { command: true } : {}),
    });
  }
  return result;
}

// A general comment on the PR that mentions ronin is feedback too: it can
// speak about several findings at once ("los de mobile") or about what the
// next explorations should leave alone.
// `asked`: the general comments asked from the tablero (#446), taken already.
async function pendingGeneralFeedback(pr: PullRequestStatus, asked: Comment[] = []): Promise<Array<GeneralFeedback & { author: string; command?: boolean }>> {
  const github = (await listIssueComments(pr.number)).sort((a, b) => a.id - b.id);
  const comments = [...github, ...asked];
  const result: Array<GeneralFeedback & { author: string; command?: boolean }> = [];
  for (const c of comments) {
    if (isBot(c.authorLogin) || !c.authorLogin || !mentionsHandle(c.body, config.githubLogin)) continue;
    if (!isCommand(c) && (await isProcessed(c))) continue;
    const conversacion = github
      .filter((o) => before(o, c))
      .map((o) => ({ autor: isBot(o.authorLogin) ? ('ronin' as const) : ('persona' as const), texto: o.body, mismoHilo: true }));
    result.push({ commentId: c.id, author: c.authorLogin, body: c.body, conversacion, ...(isCommand(c) ? { command: true } : {}) });
  }
  return result;
}

export interface RedoItem {
  app: string;
  findingId: string;
  instruction: string;
  commentId: number;
  // A general PR comment is answered as a new comment, not in a thread;
  // one asked from the tablero (#446), there.
  kind?: 'issue' | 'review' | 'command';
}

interface FindingAction {
  accion: string;
  motivo?: string;
  titulo?: string;
  propuesta?: string;
  rehacerDespues?: string;
}

interface FeedbackAction extends FindingAction {
  commentId: number;
  issue?: { titulo?: string; cuerpo?: string };
  respuesta?: string;
  // Only for a general comment: what it does to each finding it covers, and
  // what goes to the team's knowledge.
  fichas?: Array<FindingAction & { app?: string; findingId?: string }>;
  conocimiento?: Array<{ app?: string; texto?: string }>;
}

export function renderRejectedIssueClose(findingId: string, prNumber: number, motivo: string): string {
  return `Cierro este issue: la ficha ${findingId} se rechazó en el pull request de exploración #${prNumber}. Motivo: ${motivo}\n\nSi igual hace falta, se puede reabrir.`;
}

// A finding rejected, with its reason in the file and in the app's
// knowledge, so it isn't proposed again.
export async function rejectFinding(
  memoryDir: string,
  path: string,
  findingId: string,
  reason: string,
  reviewed: { revisor: string; revisado: string },
  prNumber: number,
): Promise<{ titulo: string; issue?: IssueId }> {
  const finding = parseFinding(await host().fs.readFile(path, 'utf8'));
  await host().fs.writeFile(path, serializeFinding({ ...finding, estado: 'rechazado', motivo: reason, ...reviewed }));
  await appendKnowledge(memoryDir, `${reason} (${findingId}, rechazada en #${prNumber})`);
  return finding;
}

// Applies what each new comment asks for — the agent only classifies it,
// the changes are made here: reject (finding + knowledge, and its issue
// closed if it had one), edit (title, proposal), add to the knowledge, open
// a follow-up issue. Redoing an after
// image needs the app running, so those come back for the worker.
export async function applyFeedback(pr: PullRequestStatus, batch: string, fileComments: FichaComment[], askedGeneral: Comment[] = []): Promise<RedoItem[]> {
  const [pending, general] = await Promise.all([pendingFeedback(fileComments), pendingGeneralFeedback(pr, askedGeneral)]);
  if (pending.length === 0 && general.length === 0) return [];
  const batchDir = await ensureBatchWorktree(batch);
  const apps = await appsWithMemory(batchDir);
  const comments: FindingFeedback[] = [];
  for (const p of pending) {
    const memory = await loadMemory(memoryDirFor(batchDir, p.app));
    const meta = memory.findings.find((f) => f.id === p.findingId);
    comments.push({ commentId: p.commentId, findingId: p.findingId, titulo: meta?.titulo ?? p.findingId, body: p.body, conversacion: p.conversacion });
  }
  const cards: FindingSummary[] = [];
  if (general.length > 0) {
    for (const app of apps)
      for (const f of (await loadMemory(memoryDirFor(batchDir, app))).findings)
        cards.push({ app, id: f.id, titulo: f.titulo, estado: f.estado, viewport: f.viewport });
  }
  // A directory of its own: the agent writes only there (sealed, #257).
  const outDir = join(explorationOutDir(), `feedback-${pr.number}`);
  await host().fs.rm(outDir, { recursive: true, force: true });
  await host().fs.mkdir(outDir, { recursive: true });
  const outputPath = join(outDir, 'feedback.json');
  await runAgentTask(
    explorationTask({
      type: 'explore-feedback',
      prNumber: pr.number,
      checkoutDir: batchDir,
      comments,
      ...(general.length > 0 ? { general: general.map(({ author: _author, ...g }) => g), fichas: cards } : {}),
      outputPath,
    }),
  );
  const parsed = JSON.parse(await host().fs.readFile(outputPath, 'utf8')) as { acciones?: FeedbackAction[] };

  const replies: Array<{ commentId: number; kind: 'issue' | 'review' | 'command'; body: string }> = [];
  const redo: RedoItem[] = [];
  const changes: FeedbackChange[] = [];
  const knowledge: Array<{ app: string; texto: string }> = [];
  // A rejected finding that already had its issue (a bug opens one right
  // away): closed once the rejection is committed.
  const toClose: Array<{ issue: IssueId; findingId: string; motivo: string }> = [];

  const applyToFinding = async (
    app: string,
    findingId: string,
    action: FindingAction,
    commentId: number,
    kind: 'issue' | 'review' | 'command',
    author: string,
  ): Promise<void> => {
    const reviewed = { revisor: author, revisado: new Date().toISOString() };
    const memoryDir = memoryDirFor(batchDir, app);
    const meta = (await loadMemory(memoryDir)).findings.find((f) => f.id === findingId);
    if (!meta) return;
    const path = join(memoryDir, 'findings', findingFileName(meta));
    if (action.accion === 'rechazar' && action.motivo) {
      const reason = action.motivo.trim().slice(0, 300);
      const finding = await rejectFinding(memoryDir, path, findingId, reason, reviewed, pr.number);
      changes.push({ findingId, titulo: finding.titulo, kind: 'rechazada', detail: reason });
      if (finding.issue) toClose.push({ issue: finding.issue, findingId, motivo: reason });
    } else if (action.accion === 'editar') {
      const finding = parseFinding(await host().fs.readFile(path, 'utf8'));
      const title = action.titulo?.trim() ? clip(action.titulo, LIMITS.titulo) : finding.titulo;
      let body = action.propuesta?.trim() ? replaceProposal(finding.body, action.propuesta.slice(0, 1600)) : finding.body;
      if (title !== finding.titulo) body = body.replace(/^## .*$/m, `## ${title}`);
      // The file name follows the title: a new title moves the file.
      await host().fs.rm(path, { force: true });
      await host().fs.writeFile(
        join(memoryDir, 'findings', findingFileName({ id: finding.id, titulo: title })),
        serializeFinding({ ...finding, titulo: title, body, ...reviewed }),
      );
      if (action.rehacerDespues?.trim())
        redo.push({ app, findingId, instruction: action.rehacerDespues.trim().slice(0, 1200), commentId, ...(kind !== 'review' ? { kind } : {}) });
      const what = [
        title !== finding.titulo ? `new title "${title}"` : '',
        action.propuesta?.trim() ? `new proposal: ${action.propuesta.trim().slice(0, 300)}` : '',
      ]
        .filter(Boolean)
        .join('; ');
      changes.push({ findingId, titulo: title, kind: 'editada', detail: what || 'proposal adjusted', redo: Boolean(action.rehacerDespues?.trim()) });
    }
  };

  // `app`: whose exploration it comes from, for its Linear project; unknown in
  // a general comment on a PR with findings of several apps. Assigned to
  // ronin, like a finding's issue: asking for it in the PR is the decision.
  const openIssue = async (action: FeedbackAction, ref: string, reply: string, app: string | undefined): Promise<string> => {
    if (!action.issue?.titulo?.trim()) return reply;
    const created = await openExplorationIssue({
      title: clean(action.issue.titulo.trim()).slice(0, 200),
      body: `${clean(action.issue.cuerpo?.trim() ?? '')}\n\n${ref}`,
      labels: [],
      key: `exploration-comment:${pr.number}:${action.commentId}`,
    }).catch((error) => {
      log.error(`exploración: no se pudo crear el issue pedido en el comentario ${action.commentId}`, error);
      return undefined;
    });
    if (created && app && typeof created.id === 'number') await queueExplorationProject(app, created.id);
    return created
      ? `${reply}\n\nAbrí ${issueRef(created.id)} y me lo asigné.`.trim()
      : `${reply}\n\nNo pude abrir el issue; el detalle está en el log del runner.`.trim();
  };

  for (const p of pending) {
    const action = parsed.acciones?.find((a) => a.commentId === p.commentId);
    if (!action) continue;
    let reply = action.respuesta ? clean(action.respuesta) : '';
    if (action.accion === 'crear-issue')
      reply = await openIssue(action, `Pedido en un comentario sobre la ficha ${p.findingId} del pull request de exploración #${pr.number}.`, reply, p.app);
    else await applyToFinding(p.app, p.findingId, action, p.commentId, p.command ? 'command' : 'review', p.author);
    if (reply) replies.push({ commentId: p.commentId, kind: p.command ? 'command' : 'review', body: reply });
  }

  for (const g of general) {
    const action = parsed.acciones?.find((a) => a.commentId === g.commentId);
    if (!action) continue;
    let reply = action.respuesta ? clean(action.respuesta) : '';
    // The app is only needed to tell apart findings of different apps.
    const appOf = (app?: string) => (app && apps.includes(app) ? app : apps.length === 1 ? apps[0] : undefined);
    for (const f of action.fichas ?? []) {
      const app = appOf(f.app);
      if (app && f.findingId) await applyToFinding(app, f.findingId, f, g.commentId, g.command ? 'command' : 'issue', g.author);
    }
    for (const k of action.conocimiento ?? []) {
      const app = appOf(k.app);
      const texto = k.texto?.trim().slice(0, 300);
      if (!app || !texto) continue;
      await appendKnowledge(memoryDirFor(batchDir, app), `${texto} (pedido en #${pr.number})`);
      knowledge.push({ app, texto });
    }
    if (action.issue) reply = await openIssue(action, `Pedido en un comentario del pull request de exploración #${pr.number}.`, reply, appOf(undefined));
    if (reply) replies.push({ commentId: g.commentId, kind: g.command ? 'command' : 'issue', body: reply });
  }

  if (
    (changes.length > 0 || knowledge.length > 0) &&
    (await commitAndPush(batchDir, explorationBranch(batch), feedbackCommitChange(pr.number, changes, knowledge)))
  )
    await upsertExplorationPr(batch, batchDir);
  for (const c of toClose) {
    await closeExplorationIssue(c.issue, renderRejectedIssueClose(c.findingId, pr.number, c.motivo))
      .then((closed) => closed && log.info(`exploración: issue ${issueRef(c.issue)} cerrado, ${c.findingId} se rechazó en #${pr.number}`))
      .catch((error) => log.error(`exploración: no se pudo cerrar el issue ${issueRef(c.issue)} de ${c.findingId}, rechazada`, error));
  }
  for (const r of replies)
    await replyToAsker(pr.number, { id: r.commentId, kind: r.kind }, r.body).catch((error) =>
      log.error(`exploración: no se pudo responder el comentario ${r.commentId}`, error),
    );
  for (const p of pending) await doneWith({ id: p.commentId, ...(p.command ? { kind: 'command' } : {}) }, 'review').catch(() => {});
  for (const g of general) await doneWith({ id: g.commentId, ...(g.command ? { kind: 'command' } : {}) }, 'issue').catch(() => {});
  return redo;
}
