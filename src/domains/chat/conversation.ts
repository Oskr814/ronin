import { log } from '@platform/logger.js';
import { Inbox } from '@platform/agents/conversation/inbox.js';
import type { LiveText } from '@platform/agents/conversation/live-text.js';
import { newKey } from '@platform/agents/conversation/team-key.js';
import type { TurnHooks, TurnResult } from '@platform/integrations/contract/agent.js';
import { USAGE_LIMIT_PATTERN } from '@platform/integrations/claude/process.js';
import { runCommand } from './commands.js';
import { isCommand } from './constants.js';
import { askedOf, type AgentChoice, type ChatAgent, type ChatInit, type TurnOutcome } from './conversation-init.js';
import { failedText, freshLine, quotaText, stoppedLine, stoppedText, stopWaiting, waitFor } from './lines.js';
import { chatLiveText } from './live-text.js';
import { StepLog } from './step-log.js';
import { addMessage, changed, failWorking, listMessages, moveToEnd, requeue, takeQueued, updateMessage, updateSession } from './store.js';
import { historyOf, messageText, turnText } from './turn.js';
import type { ChatMessage } from './types.js';

export type { AgentChoice, ChatAgent, ChatInit, TurnOutcome };

// One person's session of ronin in a conversation, while its process runs
// (#1079): it takes what they wrote since the last answer as one turn, gives
// it to the agent, and writes the answer. What others wrote, and what ronin
// answered them in their own sessions, the agent gets as context before each
// turn. While it answers, what the person writes reaches the answer under
// way (relay), which then goes after what it read; its text goes out as it
// comes, and they can stop it (interrupt). daemon.ts wires it to the agent,
// the checkout and the bus; this is the part a test drives.

// How far back a new context reads.
const HISTORY = 60;
const NOT_ASKED: TurnResult = { ok: false, reply: '', costUsd: null, durationMs: 0, interrupted: true };

export class ChatConversation {
  private agent: ChatAgent;
  // Whether the agent has what came before: not in a new context.
  private knows: boolean;
  // Whether a turn of this process reached it.
  private heard = false;
  private first = true;
  private turning = false;
  // A notice came while the queue was being read: it's read again.
  private missed = false;
  private abandoned = false;
  private stoppedBy: string | null = null;
  // Up to which message the agent knows, and up to which the turn under way tells it.
  private toldN: number;
  private telling: number;
  private costUsd: number;
  private agentMs: number;
  // What the agent's process said it had cost: each new one counts from zero.
  private processCost = 0;
  private key = newKey();
  // Since when the cards' news are told: its session's last turn.
  private newsSince: string;
  // The steps of the answer under way.
  private steps: StepLog | null = null;
  private choice: AgentChoice;
  private readonly inbox: Inbox<ChatMessage>;
  private readonly live: LiveText;

  constructor(private readonly init: ChatInit) {
    const { db, conversation, session } = init;
    this.choice = { model: session.model, effort: session.effort };
    this.agent = init.agent(init.resume, this.choice);
    this.knows = init.resume !== null;
    this.toldN = session.toldN;
    this.telling = session.toldN;
    this.costUsd = session.costUsd;
    this.agentMs = session.agentMs;
    this.newsSince = session.activeAt;
    this.live = chatLiveText(db, conversation);
    this.inbox = new Inbox({
      store: {
        take: () => takeQueued(db, conversation.id, this.login, { commands: false }),
        mark: (n, status) => updateMessage(db, conversation, n, { status }),
        requeue: (numbers) => requeue(db, conversation.id, numbers),
      },
      write: async (m) => messageText(this.key, (await this.handed([m]))[0]!),
      tell: (text) => this.agent.tell(text),
      failed: (error) => log.error(`chat ${conversation.id}: no se pudo pasar un mensaje`, error),
    });
  }

  private get login(): string {
    return this.init.session.login;
  }

  // Whether it has messages in hand, from when it looks for them until they're answered.
  get busy(): boolean {
    return this.turning;
  }

  // What an earlier process left half-way: its answer failed, and the
  // messages it had taken go again with the first turn.
  async recover(): Promise<void> {
    const { db, conversation } = this.init;
    await failWorking(db, conversation.id, this.login, 'La respuesta se cortó porque ronin se reinició.');
    changed(db, conversation);
  }

  // Something of the conversation changed while a turn is under way.
  relay(): Promise<void> {
    this.missed = true;

    return this.inbox.relay();
  }

  // What was done at once while it answers (#1081): a step of the answer.
  step(line: string): void {
    this.steps?.add(line);
  }

  // The person stops the answer under way; the conversation goes on.
  interrupt(): void {
    if (!this.turning) return;
    this.stoppedBy = this.login;
    this.agent.interrupt();
  }

  // The process is going: the turn under way isn't an answer.
  abandon(): void {
    this.abandoned = true;
  }

  stop(): Promise<void> {
    return this.agent.stop();
  }

  // One turn, if there's something queued.
  async turn(): Promise<TurnOutcome> {
    const { db, conversation } = this.init;
    this.turning = true;
    this.stoppedBy = null;
    try {
      let taken: ChatMessage[];
      do {
        this.missed = false;
        taken = await takeQueued(db, conversation.id, this.login, { retake: this.first });
        this.first = false;
      } while (!taken.length && this.missed);
      if (!taken.length) return 'nothing';

      // What they asked of the session is done in its place: what came after waits for it.
      const at = taken.findIndex(isCommand);
      if (at === 0) {
        await this.requeue(taken.slice(1));

        return await this.command(taken[0]!);
      }
      if (at > 0) {
        await this.requeue(taken.slice(at));
        taken = taken.slice(0, at);
      }

      const waiting = await this.init.quotaWait();
      if (waiting) return await this.waitForQuota(taken, waiting);

      await this.rechoose();
      let turn = await this.answer(taken, true);
      // What it didn't read while it answered, it answers now.
      while (turn.follow?.length) turn = await this.answer(turn.follow, false);

      return turn.outcome;
    } finally {
      // Between turns, nobody asked for anything.
      this.init.actions?.asking(null);
      this.turning = false;
    }
  }

  // One answer of the agent's to `taken`: with their text (`prompted`), or
  // the one the agent opens on its own for what it didn't read.
  private async answer(taken: ChatMessage[], prompted: boolean): Promise<{ outcome: TurnOutcome; follow?: ChatMessage[] }> {
    const { db, conversation, session } = this.init;
    await stopWaiting(db, conversation, this.login);
    // Their session had a context it can't go on with.
    if (!this.knows && !this.heard && session.agentSession !== null) await this.sayFresh();
    let { n } = await addMessage(db, conversation, {
      kind: 'ronin',
      sessionLogin: this.login,
      replyTo: taken.at(-1)!.n,
      text: '',
      status: 'working',
    });
    const steps = new StepLog((lines) => updateMessage(db, conversation, n, { steps: lines }));
    this.steps = steps;
    this.live.start(n);
    this.init.actions?.asking(askedOf(taken, this.login));

    let result = await this.ask(taken, prompted, steps);
    if (prompted && this.lost(result, steps)) {
      log.info(`chat ${conversation.id}: no se pudo retomar la sesión del agente (${result.reply}); sigue con un contexto nuevo`);
      await this.renew();
      result = await this.ask(taken, true, steps);
    }
    this.live.end();
    steps.end();
    this.steps = null;

    // What was told meanwhile: read, it was answered here; not read, the agent answers it next.
    const { read, unread } = await this.inbox.close(Boolean(result.unheard));
    const all = [...taken, ...read];
    await this.keep(result, steps);
    // What it read meanwhile was written after the answer began: it goes after
    // that, as it happened. Not one that goes again, which answers nothing yet.
    const later = Math.max(...read.map((m) => m.n));
    if (later > n && !(this.abandoned && !result.ok)) n = await moveToEnd(db, conversation, n, later);

    if (this.abandoned && !result.ok) {
      await updateMessage(db, conversation, n, {
        text: 'La respuesta se cortó: ronin vuelve a responder en un momento.',
        status: 'notice',
        steps: steps.lines,
      });
      await this.requeue([...all, ...unread]);

      return { outcome: 'failed' };
    }
    if (result.interrupted) {
      await this.stopped(n, steps);
      await this.settle(all);
      await this.requeue(unread);

      return { outcome: 'answered' };
    }
    if (!result.ok && USAGE_LIMIT_PATTERN.test(result.reply)) {
      await updateMessage(db, conversation, n, { text: 'La respuesta se cortó: se acabó la cuota del agente.', status: 'notice', steps: steps.lines });

      return { outcome: await this.waitForQuota([...all, ...unread], 'cuando vuelva la cuota') };
    }
    if (!result.ok) {
      const why = failedText(result.reply || 'el agente no respondió');
      await updateMessage(db, conversation, n, { text: [this.live.text, why].filter(Boolean).join('\n\n'), status: 'failed', steps: steps.lines });
      await this.settle(all);
      await this.requeue(unread);

      return { outcome: 'failed' };
    }

    // What it said between steps stays above its reply, as it was seen.
    const text = [result.said, result.reply.trim()].filter(Boolean).join('\n\n');
    await updateMessage(db, conversation, n, { text, status: 'done', steps: steps.lines });
    await this.settle(all);
    if (this.abandoned) await this.requeue(unread);

    return { outcome: 'answered', ...(unread.length && !this.abandoned ? { follow: unread } : {}) };
  }

  // The turn itself. One the person stopped before it was asked isn't; an
  // agent that doesn't start is a turn that went wrong.
  private async ask(taken: ChatMessage[], prompted: boolean, steps: StepLog): Promise<TurnResult> {
    const hooks: TurnHooks = {
      onText: (text) => this.live.update(text),
      onHeard: () => this.inbox.heard(),
    };
    const onStep = (line: string) => steps.add(line);

    try {
      const text = prompted ? await this.prompt(taken) : null;
      if (this.stoppedBy || this.abandoned) {
        // The turn it opened on its own goes with its process.
        if (!prompted) await this.agent.stop();

        return NOT_ASKED;
      }

      this.inbox.listen(true);

      return await (text === null ? this.agent.follow(onStep, hooks) : this.agent.ask(text, onStep, hooks));
    } catch (error) {
      log.error(`chat ${this.init.conversation.id}: el turno falló`, error);

      return { ...NOT_ASKED, interrupted: false, reply: (error as Error).message.split('\n')[0]! };
    } finally {
      this.inbox.listen(false);
    }
  }

  private async prompt(taken: ChatMessage[]): Promise<string> {
    const fresh = this.agent.starting;
    if (fresh) {
      this.key = newKey();
      this.processCost = 0;
    }
    const [messages, moved, said, intro, news] = await Promise.all([
      this.handed(taken),
      this.init.ops.refresh().catch((error: unknown) => {
        log.error(`chat ${this.init.conversation.id}: no se pudo poner al día el código`, error);

        return false;
      }),
      this.said(taken),
      this.knows ? undefined : this.init.intro(),
      this.news(),
    ]);

    return turnText({ messages, key: this.key, newKey: fresh, intro, said, moved: moved && this.knows, news });
  }

  // How the cards ended since the last turn: from now on, since this one.
  private async news(): Promise<string[]> {
    const since = this.newsSince;
    this.newsSince = new Date().toISOString();

    return (
      (await this.init.actions?.news(since).catch((error: unknown) => {
        log.error(`chat ${this.init.conversation.id}: no se pudo leer cómo terminaron las tarjetas`, error);

        return [];
      })) ?? []
    );
  }

  // What the agent doesn't have: in a new context, all that was said since it
  // starts; in one that goes on, what others said. Up to the first answer to
  // someone else still being written: that one goes whole, with the next turn.
  private async said(taken: ChatMessage[]): Promise<string> {
    const { db, conversation, session } = this.init;
    const after = this.knows ? this.toldN : session.contextFrom;
    const { messages, more } = await listMessages(db, conversation.id, this.login, { after, limit: HISTORY });
    const others = (m: ChatMessage) => m.sessionLogin !== this.login;
    const open = messages.findIndex((m) => m.status === 'working' && others(m));
    const ended = open < 0 ? messages : messages.slice(0, open);
    this.telling = ended.at(-1)?.n ?? this.toldN;

    const asked = new Set(taken.map((m) => m.n));
    // Theirs still waiting comes in a turn of its own, after a request to their session.
    const waiting = (m: ChatMessage) => m.kind === 'person' && !others(m) && ['queued', 'taken', 'told'].includes(m.status);

    return historyOf(
      (this.knows ? ended.filter(others) : messages).filter((m) => m.status !== 'working' && !asked.has(m.n) && !waiting(m)),
      more,
    );
  }

  private async handed(messages: ChatMessage[]) {
    const files = await this.init.ops.hand(messages);

    return messages.map((m) => ({ ...m, attachments: m.attachments.map((a) => ({ ...a, file: files.get(a.path) ?? a.path })) }));
  }

  // A session resumed that doesn't answer its first turn, without a word: it can't be gone on with.
  private lost(result: TurnResult, steps: StepLog): boolean {
    return (
      this.knows &&
      !this.heard &&
      !result.ok &&
      !result.interrupted &&
      !this.abandoned &&
      !this.stoppedBy &&
      !steps.lines.length &&
      !this.live.text &&
      !USAGE_LIMIT_PATTERN.test(result.reply)
    );
  }

  private async renew(): Promise<void> {
    const { db, conversation } = this.init;
    const { read, unread } = await this.inbox.close(true);
    await this.requeue([...read, ...unread]);
    await this.agent.stop();
    this.agent = this.init.agent(null, this.choice);
    this.knows = false;
    await this.sayFresh();
    await updateSession(db, conversation, this.login, { agentSession: null });
  }

  // What the person asked of their session (commands.ts): compacting it
  // takes a turn of the agent's, and quota.
  private async command(m: ChatMessage): Promise<TurnOutcome> {
    const { db, conversation, session } = this.init;
    const waiting = m.skill === 'compact' ? await this.init.quotaWait() : null;
    if (waiting) return await this.waitForQuota([m], waiting);

    await stopWaiting(db, conversation, this.login);
    await runCommand(
      {
        db,
        conversation,
        login: this.login,
        knows: this.knows,
        compact: () => this.compact(),
        forget: async (n) => {
          // A new agent, and what was said up to `n` no longer told: its first turn starts from there.
          await this.agent.stop();
          this.agent = this.init.agent(null, this.choice);
          this.knows = false;
          this.toldN = this.telling = n;
          Object.assign(session, { contextFrom: n, agentSession: null });
          await updateSession(db, conversation, this.login, { agentSession: null, contextFrom: n, toldN: n, contextUsed: null, contextWindow: null });
        },
      },
      m,
    );

    return 'answered';
  }

  private async compact(): Promise<TurnResult> {
    await this.rechoose();
    if (!this.agent.compact) return { ...NOT_ASKED, interrupted: false, reply: 'este agente no compacta su contexto' };

    const result = await this.agent.compact();
    // How full it is now, its next turn says.
    if (result.ok)
      await updateSession(this.init.db, this.init.conversation, this.login, {
        ...(this.agent.sessionId ? { agentSession: this.agent.sessionId } : {}),
        contextUsed: null,
        contextWindow: null,
      });

    return result;
  }

  // Another model or effort chosen since the agent started: it starts again
  // with them, on the same context of its own.
  private async rechoose(): Promise<void> {
    const now = await this.init.choice?.();
    if (!now || (now.model === this.choice.model && now.effort === this.choice.effort)) return;

    this.choice = now;
    const resume = this.knows ? (this.agent.sessionId ?? this.init.resume) : null;
    await this.agent.stop();
    this.agent = this.init.agent(resume, now);
  }

  private async sayFresh(): Promise<void> {
    const { db, conversation } = this.init;
    await freshLine(db, conversation, this.login);
    // Said once, even if the turn goes wrong.
    this.init.session.agentSession = null;
    // The new context counts from zero: the ring goes until its first turn says how full it is.
    await updateSession(db, conversation, this.login, { contextUsed: null, contextWindow: null });
  }

  // What the turn left in the session: only one the agent heard moves its context.
  private async keep(result: TurnResult, steps: StepLog): Promise<void> {
    const { db, conversation, place } = this.init;
    const heard = result.ok || (!this.abandoned && result.interrupted && Boolean(this.live.text || steps.lines.length));
    if (heard) {
      this.knows = true;
      this.heard = true;
      this.toldN = Math.max(this.toldN, this.telling);
    }
    if (result.costUsd !== null) {
      this.costUsd += Math.max(0, result.costUsd - this.processCost);
      this.processCost = result.costUsd;
    }
    this.agentMs += result.durationMs;
    await updateSession(db, conversation, this.login, {
      ...(heard && this.agent.sessionId ? { ...place, agentSession: this.agent.sessionId, toldN: this.toldN } : {}),
      // How full its context is, for the ring: without the window the agent doesn't say it.
      ...(result.context ? { contextUsed: result.context.used, contextWindow: result.context.window } : {}),
      costUsd: this.costUsd,
      agentMs: this.agentMs,
      active: true,
    });
  }

  // Stopped: what it had written stays, with who stopped it after. Nothing written, only that.
  private async stopped(n: number, steps: StepLog): Promise<void> {
    const { db, conversation } = this.init;
    const text = this.live.text;
    if (!text && !steps.lines.length) return updateMessage(db, conversation, n, { text: stoppedText(this.login), status: 'notice' });

    await updateMessage(db, conversation, n, { text, status: 'done', steps: steps.lines });
    await stoppedLine(db, conversation, this.login);
  }

  private async settle(messages: ChatMessage[]): Promise<void> {
    for (const m of messages) await updateMessage(this.init.db, this.init.conversation, m.n, { status: 'done' });
  }

  private requeue(messages: ChatMessage[]): Promise<void> {
    return requeue(
      this.init.db,
      this.init.conversation.id,
      messages.map((m) => m.n),
    );
  }

  // Without quota the messages wait: back to the queue, and the conversation says until when, once.
  private async waitForQuota(taken: ChatMessage[], until: string): Promise<'quota'> {
    await this.requeue(taken);
    await waitFor(this.init.db, this.init.conversation, this.login, quotaText(until));

    return 'quota';
  }
}
