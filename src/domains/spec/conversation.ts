import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { TurnResult } from '@platform/agents/live-claude.js';
import { USAGE_LIMIT_PATTERN } from '@platform/integrations/claude/process.js';
import {
  addMessage,
  failWorking,
  getSession,
  listMessages,
  RONIN,
  requeue,
  takeQueued,
  updateMessage,
  updateSession,
  type SpecFile,
  type SpecMessage,
  type SpecSession,
} from './store.js';
import { checkText, prBody, readAnswer, sectionOf, splitWrites, turnText, type ReadAnswer } from './turn.js';
import { PR_NOTE } from './pr.js';
import type { SpecPrototype } from './prototypes.js';

// A spec's conversation while its process runs (#772): it takes the team's
// messages, all those queued since the last answer as one turn, gives them
// to the agent, keeps what it wrote inside the spec's folder and throws
// away the rest, and writes ronin's answer. When someone asks for the pull
// request, it checks the spec first (coverage, and what a reader who'll
// implement it found) and opens it, with what's left to decide as open
// questions; the
// same check runs as soon as the agent says nothing is left, so «ready»
// comes after it, and a request with the spec unchanged opens at once; from
// then on each answer that changes the spec is a commit on it. daemon.ts
// wires it to the agent, the checkout and the bus; this is the part a test
// drives.

export interface SpecAgent {
  readonly busy: boolean;
  readonly sessionId: string | null;
  ask(text: string, onStep: (line: string) => void): Promise<TurnResult>;
}

// The checkout, as the conversation works on it (live-edit's checkout.ts
// and branch.ts, as its user), and the pull request.
export interface SpecOps {
  snapshot(): Promise<string>;
  changedPaths(from: string, to: string): Promise<string[]>;
  restore(tree: string, paths: string[]): Promise<void>;
  // The draft against the base: the spec folder's files.
  draft(tree: string, changedIn: Map<string, number>): Promise<SpecFile[]>;
  // The attachments of these messages, where the agent can read them.
  hand(messages: SpecMessage[]): Promise<Map<string, string>>;
  // A file of the spec's folder, '' when it isn't there.
  read(file: string): Promise<string>;
  // With the pull request open, a turn holds the branch (revise-spec writes
  // to it too) and starts from what's on GitHub.
  exclusive<T>(fn: () => Promise<T>): Promise<T>;
  sync(): Promise<void>;
  // The folder's changes as a commit, pushed: its SHA, or null when nothing changed.
  publish(message: string, expected: string | null): Promise<string | null>;
  // What a reader who'll implement the spec finds in it; `earlier`, the
  // answers to the earlier reads.
  review(earlier: string[]): Promise<string>;
  // A prototype the agent asked for (#801): launched, or why not — another
  // is still being made, or the spec has no app to make it in.
  prototype(input: { instruction: string; by: string }): Promise<{ n: number } | { busy: number } | { noApp: true }>;
  // The prototypes that ended since the agent last heard, now told.
  untold(): Promise<SpecPrototype[]>;
  // The last prototype that came out, for the pull request's description.
  lastPrototype(): Promise<SpecPrototype | null>;
  openPr(input: { title: string; body: string }): Promise<{ number: number; url: string }>;
  // The tracker's milestone once it's open (milestones.ts).
  announce?(pr: { number: number; url: string; decisions: string }): Promise<void>;
}

export interface ConversationInit {
  db: Db;
  session: SpecSession;
  agent: SpecAgent;
  ops: SpecOps;
  // The text before the first message, when the agent has no session to resume.
  intro: () => Promise<string>;
  // Why it can't run a turn now (no quota), with when it goes on; null when it can.
  quotaWait: () => Promise<string | null>;
  // What the code integration calls a change (#611).
  change?: { one: string };
}

export type TurnOutcome = 'answered' | 'nothing' | 'quota' | 'failed';

const STEP_PERSIST_MS = 1000;
// The first step of a check's answer: what tells it apart from a turn's.
export const CHECK_STEP = 'Buscó decisiones pendientes';

export class SpecConversation {
  private discarded: string[] = [];
  private turns = 0;
  private costBase: number;
  private agentMs: number;
  private readonly changedIn = new Map<string, number>();
  private lastActive = Date.now();
  // The process is going (stopped, or the runner): the turn under way isn't an answer.
  private abandoned: 'stopped' | 'cut' | null = null;
  // The last turn's agent said nothing is left to decide.
  private saidReady = false;
  // The last check that passed: the spec as it was then, and the pull request's title.
  private reviewed: { tree: string; title: string } | null = null;
  // A check an earlier process left cut, to run again.
  private reviewDue = false;

  constructor(private readonly init: ConversationInit) {
    this.costBase = init.session.costUsd;
    this.agentMs = init.session.agentMs;
    for (const f of init.session.files) if (f.changedIn !== null) this.changedIn.set(f.path, f.changedIn);
  }

  // The last message, either side's, for the idle close.
  get activeAt(): number {
    return this.lastActive;
  }

  private get change(): string {
    return this.init.change?.one ?? 'pull request';
  }

  // What an earlier process left half-way: its answer failed; the messages
  // it had taken go again with the next turn, and a pull request it was
  // opening is asked for again.
  // A check cut half-way runs again; an answer, its messages go again with
  // the next turn. Either way the cut one says so.
  async recover(): Promise<void> {
    const { db, session } = this.init;
    const cut = (await listMessages(db, session.id)).filter((m) => m.author === RONIN && m.status === 'working');
    for (const m of cut)
      await updateMessage(db, session, m.n, {
        text:
          m.steps[0] === CHECK_STEP ? 'La revisión se cortó porque ronin se reinició: vuelve a empezar.' : 'La respuesta se cortó porque ronin se reinició.',
      });
    await failWorking(db, session.id);
    const now = await getSession(db, session.id);
    if (now?.prState === 'opening') await updateSession(db, now.id, { prState: 'requested' });
    else if (!now?.prState && cut.some((m) => m.steps[0] === CHECK_STEP)) this.reviewDue = true;
  }

  // Before stopping the agent: the turn under way, if any, ends as `why` says.
  abandon(why: 'stopped' | 'cut'): void {
    this.abandoned = why;
  }

  // One turn, if there's something queued, or the pull request, if it was asked for.
  async turn(): Promise<TurnOutcome> {
    const { db, session, ops } = this.init;
    const now = (await getSession(db, session.id)) ?? session;
    const first = this.turns === 0;
    const taken = await takeQueued(db, session.id, { retake: first });
    if (!taken.length) {
      if (now.prState === 'requested') return this.openPr(now);
      if (!this.reviewDue || now.prState) return 'nothing';
      this.reviewDue = false;

      return (await this.check('review', '')).outcome;
    }
    this.reviewDue = false;

    this.lastActive = Date.now();
    const waiting = await this.init.quotaWait();
    if (waiting) {
      await this.waitForQuota(taken, waiting);
      return 'quota';
    }
    let wrote = false;

    return ops
      .exclusive(async () => {
        if (now.prState === 'open') await ops.sync();
        const turn = await this.answer(taken, async (files) => {
          const resumed = first && session.agentSession !== null;

          return turnText({
            messages: taken.map((m) => ({
              author: m.author,
              text: m.text,
              attachments: m.attachments.map((a) => ({ ...a, file: files.get(a.path) ?? a.path })),
            })),
            discarded: this.discarded,
            ...(first && !resumed ? { intro: await this.init.intro() } : {}),
            resumed,
            ...(now.prState === 'open' && now.prNumber ? { pr: { number: now.prNumber, change: this.change } } : {}),
            prototypes: await ops.untold(),
          });
        });
        if (turn.outcome === 'answered' && turn.wrote && now.prState === 'open') await this.push(now, turn.answer!);
        if (turn.outcome === 'answered' && turn.answer?.prototype) await this.prototype(turn.answer.prototype.instruction, taken.at(-1)!.author);
        this.saidReady = turn.outcome === 'answered' && turn.answer?.ready === true && !now.prState;
        wrote = turn.outcome === 'answered' && turn.wrote === true;

        return turn.outcome;
      })
      .then(async (outcome) => {
        if (outcome !== 'answered') return outcome;
        const ready = this.saidReady;
        this.saidReady = false;
        const later = await getSession(db, session.id);
        if (later?.prState) return outcome;
        // It thinks nothing is left to decide: before the team hears it's
        // ready, the reader who'll implement it reads it, in an answer of its own.
        if (ready) {
          if (this.reviewed?.tree !== (await ops.snapshot())) await this.check('review', '');
          return outcome;
        }
        // Its first draft: the reader reads it right away, so what the team
        // has to decide comes up while it's talking, not when it closes.
        if (wrote && (await this.earlierChecks()).length === 0) await this.check('draft', '');

        return outcome;
      });
  }

  // The spec read by whoever will implement it, and checked by the agent
  // with what that reader found: `review`, after the agent said nothing is
  // left to decide; `open`, when someone asked for the pull request and the
  // spec changed since the last check that passed. Whether nothing is left.
  private async check(mode: 'draft' | 'review' | 'open', by: string): Promise<{ outcome: TurnOutcome; ready: boolean; title: string }> {
    const { session, ops } = this.init;
    const earlier = await this.earlierChecks();
    let findings = '';
    const turn = await this.answer(
      [],
      async () => {
        findings = await ops.review(earlier).catch((error: unknown) => {
          log.error(`spec ${session.issueKey}: la lectura de quien lo implementa falló`, error);
          return '';
        });

        return checkText({ mode, by, findings });
      },
      [CHECK_STEP],
    );
    const ready = turn.outcome === 'answered' && turn.answer?.ready === true;
    this.reviewed = ready ? { tree: await ops.snapshot(), title: turn.answer?.title ?? '' } : null;

    return { outcome: turn.outcome, ready, title: turn.answer?.title ?? '' };
  }

  // What the earlier checks answered, oldest first: the reader doesn't open
  // again what they settled. From the messages, so a new process has them too.
  private async earlierChecks(): Promise<string[]> {
    const { db, session } = this.init;

    return (await listMessages(db, session.id)).filter((m) => m.author === RONIN && m.status === 'done' && m.steps[0] === CHECK_STEP).map((m) => m.text);
  }

  // The pull request someone asked for: the spec checked, then opened if
  // nothing is left to decide; otherwise the conversation asks.
  private async openPr(now: SpecSession): Promise<TurnOutcome> {
    const { db, session, ops } = this.init;
    const waiting = await this.init.quotaWait();
    if (waiting) {
      await this.notice(`Sin cuota de Claude: el ${this.change} se abre ${waiting}.`);
      return 'quota';
    }

    await updateSession(db, session.id, { prState: 'opening' });
    const by = now.prRequestedBy ?? 'Alguien del equipo';
    // Checked already, and nothing changed since: it opens right away.
    // Otherwise it's checked, and opens all the same: what's left to decide
    // goes as open questions, and the conversation goes on until the merge.
    let named = this.reviewed?.title ?? '';
    if (this.reviewed?.tree !== (await ops.snapshot())) {
      const checked = await this.check('open', by);
      if (checked.outcome !== 'answered') {
        await updateSession(db, session.id, { prState: null, prRequestedBy: null });
        return checked.outcome;
      }
      named = checked.title;
    }

    try {
      const spec = await ops.read('spec.md');
      const title = named || firstHeading(spec) || `Spec de ${session.issueKey}`;
      const sha = await ops.publish(CONVENTIONAL.test(title) ? title : `docs(spec): ${title}`, null);
      const prototype = await ops.lastPrototype().catch((error: unknown) => {
        log.error(`spec ${session.issueKey}: no se pudo leer su último prototipo`, error);
        return null;
      });
      const summary = firstParagraph(sectionOf(spec, /^(el )?problema|^contexto/i)) || `El spec de ${session.issueKey}.`;
      const opened = await ops.openPr({ title, body: prBody({ summary, specDir: session.specDir, spec, prototype, note: PR_NOTE }) });
      await updateSession(db, session.id, { prNumber: opened.number, prState: 'open', ...(sha ? { headSha: sha } : {}) });
      await ops.announce?.({ number: opened.number, url: opened.url, decisions: sectionOf(spec, /^decisiones/i) });
      await this.notice(`${by} abrió el ${this.change} #${opened.number} (draft). Lo que cambie desde ahora va en un commit nuevo; termina al mergearlo.`);
      log.info(`spec ${session.issueKey}: abrió el ${this.change} #${opened.number}`);
    } catch (error) {
      log.error(`spec ${session.issueKey}: no se pudo abrir el ${this.change}`, error);
      await updateSession(db, session.id, { prState: null, prRequestedBy: null });
      await this.notice(`No se pudo abrir el ${this.change}: ${(error as Error).message.split('\n')[0]}. Se puede volver a pedir.`);
      return 'failed';
    }

    return 'answered';
  }

  // The prototype the agent asked for, on its way: the conversation shows it
  // while it's made. When it can't start, the conversation says why.
  private async prototype(instruction: string, by: string): Promise<void> {
    const { session, ops } = this.init;
    try {
      const launched = await ops.prototype({ instruction, by });
      if ('busy' in launched) await this.notice(`El prototipo ${launched.busy} todavía se está armando: el siguiente se puede pedir cuando termine.`);
      else if ('noApp' in launched) await this.notice('Este spec no tiene una aplicación en la que armar un prototipo.');
      else log.info(`spec ${session.issueKey}: pidió el prototipo ${launched.n}`);
    } catch (error) {
      log.error(`spec ${session.issueKey}: no se pudo pedir el prototipo`, error);
      await this.notice(`No se pudo pedir el prototipo: ${(error as Error).message.split('\n')[0]}.`);
    }
  }

  // An answer that changed the spec, on the pull request.
  private async push(now: SpecSession, answer: ReadAnswer): Promise<void> {
    const { db, session, ops } = this.init;
    const what = answer.changed
      .map((c) => c.section || c.file)
      .slice(0, 3)
      .join(', ');
    try {
      const sha = await ops.publish(`docs(spec): ${what || 'cambios de la conversación'}`, now.headSha);
      if (!sha) return;
      await updateSession(db, session.id, { headSha: sha });
      await this.notice(`Commit ${sha.slice(0, 7)} en el ${this.change} #${now.prNumber}.`);
    } catch (error) {
      log.error(`spec ${session.issueKey}: no se pudo subir el commit`, error);
      await this.notice(
        `No se pudo subir el cambio al ${this.change}: ${(error as Error).message.split('\n')[0]}. Queda en el borrador y va con la próxima respuesta.`,
      );
    }
  }

  // One answer of the agent's: to `taken` (none for the check before the
  // pull request), with the text `prompt` makes. Its writes outside the
  // folder go; the rest is the draft.
  private async answer(
    taken: SpecMessage[],
    prompt: (files: Map<string, string>) => Promise<string>,
    firstSteps: string[] = [],
  ): Promise<{ outcome: TurnOutcome; answer?: ReadAnswer; wrote?: boolean }> {
    const { db, session, agent, ops } = this.init;
    this.turns++;
    const n = await addMessage(db, session, { author: RONIN, text: '', status: 'working' });
    const steps: string[] = [...firstSteps];
    if (steps.length) await updateMessage(db, session, n, { steps });
    // Saved at most every STEP_PERSIST_MS, and the last one always: what the page shows is never behind.
    let persisted = 0;
    let pending: ReturnType<typeof setTimeout> | null = null;
    const save = () => {
      pending = null;
      persisted = Date.now();
      void updateMessage(db, session, n, { steps }).catch(() => {});
    };
    const onStep = (line: string) => {
      if (steps.at(-1) === line) return;
      steps.push(line);
      if (pending) return;
      const wait = STEP_PERSIST_MS - (Date.now() - persisted);
      if (wait <= 0) save();
      else pending = setTimeout(save, wait);
    };

    let result: TurnResult;
    let before: string;
    try {
      const files = await ops.hand(taken);
      before = await ops.snapshot();
      result = await agent.ask(await prompt(files), onStep);
    } catch (error) {
      log.error(`spec ${session.issueKey}: el turno falló`, error);
      await this.fail(taken, n, steps, (error as Error).message.split('\n')[0]!);
      return { outcome: 'failed' };
    }

    if (pending) clearTimeout(pending);
    if (this.abandoned) {
      await this.cut(taken, n, steps);
      return { outcome: 'failed' };
    }
    if (!result.ok && USAGE_LIMIT_PATTERN.test(result.reply)) {
      await updateMessage(db, session, n, { status: 'failed', steps });
      await this.waitForQuota(taken, 'cuando vuelva la cuota');
      return { outcome: 'quota' };
    }
    if (!result.ok && !result.interrupted) {
      await this.fail(taken, n, steps, result.reply || 'el agente no respondió');
      return { outcome: 'failed' };
    }

    // What it wrote outside the spec's folder goes, and it's told with the next turn.
    const after = await ops.snapshot();
    const { inside, outside } = splitWrites(await ops.changedPaths(before, after), session.specDir);
    if (outside.length) await ops.restore(before, outside);
    // A turn told the agent what went before; a check (no messages) didn't, and keeps it for the next turn.
    this.discarded = taken.length ? outside : [...this.discarded, ...outside];
    for (const path of inside) this.changedIn.set(path, n);
    const files = await ops.draft(outside.length ? await ops.snapshot() : after, this.changedIn);

    const answer = readAnswer(result.reply);
    await updateMessage(db, session, n, {
      text: answer.text,
      status: 'done',
      steps,
      suggestions: answer.suggestions,
      changed: inside.length ? answer.changed : [],
    });
    await this.settle(taken);
    this.agentMs += result.durationMs;
    this.lastActive = Date.now();
    await updateSession(db, session.id, {
      files,
      ...(result.costUsd !== null ? { costUsd: this.costBase + result.costUsd } : {}),
      agentMs: this.agentMs,
      ...(agent.sessionId ? { agentSession: agent.sessionId } : {}),
      active: true,
    });

    return { outcome: 'answered', answer, wrote: inside.length > 0 };
  }

  // The process starts again with a new agent: its cost starts at zero.
  rebase(costUsd: number): void {
    this.costBase = costUsd;
  }

  private async notice(text: string): Promise<void> {
    await addMessage(this.init.db, this.init.session, { author: RONIN, text, status: 'notice' });
  }

  private async settle(taken: SpecMessage[]): Promise<void> {
    for (const m of taken) await updateMessage(this.init.db, this.init.session, m.n, { status: 'done' });
  }

  private async fail(taken: SpecMessage[], n: number, steps: string[], why: string): Promise<void> {
    const { db, session } = this.init;
    await updateMessage(db, session, n, {
      text: `No se pudo responder: ${why}. Vuelve a escribir el mensaje para intentarlo de nuevo.`,
      status: 'failed',
      steps,
    });
    await this.settle(taken);
  }

  // Stopped: the answer goes, said so. The runner going: the messages go
  // back to the queue, for the next process to answer.
  private async cut(taken: SpecMessage[], n: number, steps: string[]): Promise<void> {
    const { db, session } = this.init;
    if (this.abandoned === 'stopped') {
      await updateMessage(db, session, n, { text: 'Se detuvo el spec mientras ronin respondía.', status: 'notice', steps });
      await this.settle(taken);
      return;
    }
    await updateMessage(db, session, n, { text: 'La respuesta se cortó: ronin vuelve a responder en un momento.', status: 'notice', steps });
    await requeue(
      db,
      session.id,
      taken.map((m) => m.n),
    );
  }

  // Without quota the messages wait: back to the queue, and the conversation
  // says until when, once.
  private async waitForQuota(taken: SpecMessage[], until: string): Promise<void> {
    const { db, session } = this.init;
    await requeue(
      db,
      session.id,
      taken.map((m) => m.n),
    );
    const text = `Sin cuota de Claude: el mensaje espera y ronin responde ${until}.`;
    const last = (await listMessages(db, session.id)).filter((m) => m.author === RONIN).at(-1);
    if (last?.status !== 'notice' || last.text !== text) await addMessage(db, session, { author: RONIN, text, status: 'notice' });
  }
}

const firstHeading = (markdown: string) => /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim().slice(0, 120) ?? '';
// A title that already reads as a commit's («docs(spec): …»).
const CONVENTIONAL = /^[a-z]+(\([^)]*\))?!?:\s/;
const firstParagraph = (text: string) => text.split(/\n\s*\n/)[0]?.trim() ?? '';
