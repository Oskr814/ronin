import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { TurnHooks, TurnResult } from '@platform/integrations/contract/agent.js';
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
  type SpecMessage,
  type SpecSession,
} from './store.js';
import { readAnswer, splitWrites, turnText } from './turn.js';
import type { ReadAnswer, SpecPrototype, SpecOps } from './types.js';
import { CHECK_STEP, SpecPullRequest, type TurnOutcome } from './conversation/pull-request.js';
import { newKey, teamMessage } from './team-key.js';
import { LiveText } from './live-text.js';

// A spec's conversation while its process runs (#772): it takes the team's
// messages, all those queued since the last answer as one turn, gives them
// to the agent, keeps what it wrote inside the spec's folder and throws
// away the rest, and writes ronin's answer. When someone asks for the pull
// request, it checks the spec first (coverage, and what a reader who'll
// implement it found) and opens it, with what's left to decide as open
// questions; from then on each answer that changes the spec is a commit on
// it. worker.ts wires it to the agent (a process that stays up while the
// conversation goes on, #841, #931), the checkout and the bus; this is the
// part a test drives.
//
// While ronin answers (#931), what the team writes reaches the answer under
// way (relay), its text goes out as it comes (LiveText), and whoever wrote
// can stop it (interrupt) without stopping the spec.

export interface SpecAgent {
  readonly busy: boolean;
  readonly sessionId: string | null;
  // Whether the next turn starts the agent's process: then it's told the key again (#931).
  readonly starting?: boolean;
  ask(text: string, onStep: (line: string) => void, hooks?: TurnHooks): Promise<TurnResult>;
  // A message for the answer under way, and the answer to what it didn't read (#931).
  tell?(text: string): boolean;
  follow?(onStep: (line: string) => void, hooks?: TurnHooks): Promise<TurnResult>;
  interrupt?(): void;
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

export { CHECK_STEP, type TurnOutcome };

const STEP_PERSIST_MS = 1000;

export class SpecConversation {
  private discarded: string[] = [];
  private turns = 0;
  private costBase: number;
  private agentMs: number;
  private readonly changedIn = new Map<string, number>();
  // The process is going (stopped, or the runner): the turn under way isn't an answer.
  private abandoned: 'stopped' | 'cut' | null = null;
  // The key of the team's messages (#931): a new one with each process of the agent.
  private key = newKey();
  // A turn that answers the team is under way: what they write reaches it (#931).
  private listening = false;
  // What was told to the answer under way, and whether it reached it.
  private told: Array<{ m: SpecMessage; heard: boolean }> = [];
  private relaying: Promise<void> = Promise.resolve();
  // Who stopped the answer under way.
  private stoppedBy: string | null = null;
  // A new key the agent hasn't heard yet: the next turn tells it.
  private keyPending = false;
  private readonly live: LiveText;
  private readonly pr: SpecPullRequest;

  constructor(private readonly init: ConversationInit) {
    this.live = new LiveText(init.db, init.session);
    this.pr = new SpecPullRequest({
      db: init.db,
      session: init.session,
      ops: init.ops,
      change: this.change,
      quotaWait: init.quotaWait,
      answer: (taken, prompt, firstSteps) => this.answer(taken, prompt, firstSteps),
      notice: (text) => this.notice(text),
    });
    this.costBase = init.session.costUsd;
    this.agentMs = init.session.agentMs;
    for (const f of init.session.files) if (f.changedIn !== null) this.changedIn.set(f.path, f.changedIn);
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
  }

  // A notice of the conversation while an answer is under way (#931): a
  // request to stop it, or messages of the team, told to it.
  relay(event: Record<string, unknown>): Promise<void> {
    if (typeof event.interrupt === 'string') {
      this.interrupt(event.interrupt);
      return Promise.resolve();
    }
    this.relaying = this.relaying
      .then(() => this.tellQueued())
      .catch((error: unknown) => log.error(`spec ${this.init.session.issueKey}: no se pudo pasar un mensaje`, error));

    return this.relaying;
  }

  // Stops the answer under way; the conversation goes on.
  interrupt(by: string): void {
    if (!this.init.agent.busy || !this.init.agent.interrupt) return;
    this.stoppedBy = by;
    this.init.agent.interrupt();
  }

  private async tellQueued(): Promise<void> {
    const { db, session, agent, ops } = this.init;
    if (!this.listening || !agent.tell) return;
    const queued = await takeQueued(db, session.id);
    for (const m of queued) {
      const files = await ops.hand([m]);
      const attachments = m.attachments.map((a) => ({ ...a, file: files.get(a.path) ?? a.path }));
      if (this.listening && agent.tell(teamMessage(this.key, { ...m, attachments }))) {
        this.told.push({ m, heard: false });
        await updateMessage(db, session, m.n, { status: 'told' });
      } else await requeue(db, session.id, [m.n]);
    }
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
    if (!taken.length) return now.prState === 'requested' ? this.pr.open(now) : 'nothing';

    const waiting = await this.init.quotaWait();
    if (waiting) {
      await this.waitForQuota(taken, waiting);
      return 'quota';
    }

    return ops.exclusive(async () => {
      if (now.prState === 'open') await ops.sync();
      let turn = await this.answer(
        taken,
        async (files) => {
          const resumed = first && session.agentSession !== null;

          const newKey = this.keyPending;
          this.keyPending = false;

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
            live: await ops.untoldAsks(),
            specDir: session.specDir,
            key: this.key,
            newKey,
          });
        },
        [],
        { listen: true },
      );
      for (let by = taken.at(-1)!.author; ;) {
        if (turn.outcome === 'answered' && turn.wrote && now.prState === 'open') await this.pr.push(now, turn.answer!);
        if (turn.outcome === 'answered' && turn.answer?.prototype) await this.prototype(turn.answer.prototype, by);
        if (!turn.follow?.length) return turn.outcome;
        // What it didn't read while it answered, it answers now (#931).
        by = turn.follow.at(-1)!.author;
        turn = await this.answer(turn.follow, null, [], { listen: true });
      }
    });
  }

  // The prototype the agent asked for, on its way: the conversation shows it
  // while it's made. When it can't start, the conversation says why.
  private async prototype(asked: { instruction: string; of?: number }, by: string): Promise<void> {
    const { session, ops } = this.init;
    try {
      const launched = await ops.prototype({ ...asked, by });
      if ('busy' in launched) await this.notice(`El prototipo ${launched.busy} todavía se está armando: el siguiente se puede pedir cuando termine.`);
      else if ('unknown' in launched) await this.notice(`No hay un prototipo ${launched.unknown} que cambiar.`);
      else log.info(`spec ${session.issueKey}: pidió el prototipo ${launched.n}`);
    } catch (error) {
      log.error(`spec ${session.issueKey}: no se pudo pedir el prototipo`, error);
      await this.notice(`No se pudo pedir el prototipo: ${(error as Error).message.split('\n')[0]}.`);
    }
  }

  // One answer of the agent's: to `taken` (none for the check before the
  // pull request), with the text `prompt` makes, or the one the agent opened
  // on its own for what it didn't read (no prompt, #931). Its writes
  // outside the folder go; the rest is the draft. `listen`: what the team
  // writes meanwhile reaches it; what it didn't read comes back in `follow`.
  private async answer(
    taken: SpecMessage[],
    prompt: ((files: Map<string, string>) => Promise<string>) | null,
    firstSteps: string[] = [],
    opts: { listen?: boolean } = {},
  ): Promise<{ outcome: TurnOutcome; answer?: ReadAnswer; wrote?: boolean; follow?: SpecMessage[] }> {
    const { db, session, agent, ops } = this.init;
    this.turns++;
    if (prompt && (agent.starting ?? this.turns === 1)) {
      this.key = newKey();
      this.keyPending = true;
    }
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
    const hooks: TurnHooks = {
      onText: (text) => this.live.update(text),
      // What was told so far reached it: those messages are read, and this answer answers them.
      onHeard: () => {
        for (const t of this.told.filter((x) => !x.heard)) {
          t.heard = true;
          void updateMessage(db, session, t.m.n, { status: 'taken' }).catch(() => {});
        }
      },
    };

    let result: TurnResult;
    let before: string;
    this.stoppedBy = null;
    this.live.start(n);
    try {
      const files = await ops.hand(taken);
      before = await ops.snapshot();
      const text = prompt ? await prompt(files) : null;
      this.listening = opts.listen === true && agent.tell !== undefined;
      result = text === null ? await agent.follow!(onStep, hooks) : await agent.ask(text, onStep, hooks);
    } catch (error) {
      log.error(`spec ${session.issueKey}: el turno falló`, error);
      await this.fail(taken, n, steps, (error as Error).message.split('\n')[0]!);
      return { outcome: 'failed' };
    } finally {
      this.listening = false;
      this.live.end();
    }

    // What was told meanwhile: read, it was answered here; not read, the agent answers it next.
    await this.relaying;
    const told = this.told.splice(0);
    const answered = [...taken, ...told.filter((t) => t.heard || !result.unheard).map((t) => t.m)];
    const unheard = result.unheard ? told.filter((t) => !t.heard).map((t) => t.m) : [];

    if (pending) clearTimeout(pending);
    if (this.abandoned) {
      await this.cut([...answered, ...unheard], n, steps);
      return { outcome: 'failed' };
    }
    if (!result.ok && USAGE_LIMIT_PATTERN.test(result.reply)) {
      await updateMessage(db, session, n, { status: 'failed', steps });
      await this.waitForQuota([...answered, ...unheard], 'cuando vuelva la cuota');
      return { outcome: 'quota' };
    }
    if (!result.ok && !result.interrupted) {
      await this.fail(answered, n, steps, result.reply || 'el agente no respondió');
      await requeue(
        db,
        session.id,
        unheard.map((m) => m.n),
      );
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

    // Stopped by someone: what it had written stays, said so.
    const stoppedBy = result.interrupted ? this.stoppedBy : null;
    const answer = stoppedBy ? { text: this.live.text, suggestions: [], changed: [] } : readAnswer(result.reply);
    await updateMessage(db, session, n, {
      // What it said between steps stays above its reply, as it was seen.
      text: stoppedBy ? answer.text : [result.said, answer.text].filter(Boolean).join('\n\n'),
      status: 'done',
      steps,
      suggestions: answer.suggestions,
      changed: inside.length ? answer.changed : [],
    });
    await this.settle(answered);
    if (stoppedBy) await this.notice(`${stoppedBy} detuvo la respuesta.`);
    this.agentMs += result.durationMs;
    await updateSession(db, session.id, {
      files,
      // Each turn's process says what it cost: the session's is their sum.
      ...(result.costUsd !== null ? { costUsd: (this.costBase += result.costUsd) } : {}),
      agentMs: this.agentMs,
      ...(agent.sessionId ? { agentSession: agent.sessionId } : {}),
      active: true,
    });
    // The agent answers what it didn't read on its own; one that can't, or that was stopped, in the next turn.
    const follows = unheard.length > 0 && agent.follow !== undefined && !result.interrupted;
    if (unheard.length && !follows)
      await requeue(
        db,
        session.id,
        unheard.map((m) => m.n),
      );

    return { outcome: 'answered', answer, wrote: inside.length > 0, ...(follows ? { follow: unheard } : {}) };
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
    const text = `Sin cuota del agente: el mensaje espera y ronin responde ${until}.`;
    const last = (await listMessages(db, session.id)).filter((m) => m.author === RONIN).at(-1);
    if (last?.status !== 'notice' || last.text !== text) await addMessage(db, session, { author: RONIN, text, status: 'notice' });
  }
}
