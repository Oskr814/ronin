import { log } from '@platform/logger.js';
import { Inbox } from '@platform/agents/conversation/inbox.js';
import { newKey } from '@platform/agents/conversation/team-key.js';
import type { TurnHooks, TurnResult } from '@platform/integrations/contract/agent.js';
import { USAGE_LIMIT_PATTERN } from '@platform/integrations/claude/process.js';
import { ASK_AGAIN_TEXT, CHANGE_TEXT, modeOf, type ChangeWork } from './change.js';
import { runCommand } from './commands.js';
import { isCommand } from './constants.js';
import { ChatSessionState } from './conversation-base.js';
import { askedOf, type AgentChoice, type ChatAgent, type ChatInit, type TurnOutcome } from './conversation-init.js';
import { changeRefused, failedText, stopWaiting, waitFor } from './lines.js';
import { StepLog } from '@platform/agents/conversation/step-log.js';
import { addMessage, changed, heldFor, listMessages, moveToEnd, requeue, takeQueued, updateMessage, updateSession } from './store.js';
import { historyOf, messageText, turnText } from './turn.js';
import type { ChatMessage, ChatMode } from './types.js';

export type { AgentChoice, ChatAgent, ChatInit, TurnOutcome };

// One person's session of ronin in a conversation, while its process runs
// (#1079): it takes what they wrote since the last answer as one turn, gives
// it to the agent, and writes the answer. What others wrote, and what ronin
// answered them in their own sessions, the agent gets as context before each
// turn. While it answers, what the person writes reaches the answer under
// way (relay), which then goes after what it read; its text goes out as it
// comes, and they can stop it (interrupt). A turn in Cambiar holds the
// branch's workshop and leaves a commit (change.ts). daemon.ts wires it to
// the agent, the checkout and the bus; this is the part a test drives.

// How far back a new context reads.
const HISTORY = 60;
const NOT_ASKED: TurnResult = { ok: false, reply: '', durationMs: 0, interrupted: true };

export class ChatConversation extends ChatSessionState {
  private readonly inbox: Inbox<ChatMessage>;
  // The mode of the turn under way: what reaches it meanwhile is of the same.
  private mode: ChatMode = 'ask';
  // Rings when a message just sent can be read.
  private holding: NodeJS.Timeout | undefined;

  constructor(init: ChatInit) {
    super(init);
    const { db, conversation } = init;
    this.inbox = new Inbox({
      store: {
        take: () => takeQueued(db, conversation.id, this.login, { commands: false, mode: this.mode }),
        mark: (n, status) => updateMessage(db, conversation, n, { status }),
        requeue: (numbers) => requeue(db, conversation.id, numbers),
      },
      write: async (m) => messageText(this.key, (await this.handed([m]))[0]!),
      tell: (text) => this.agent.tell(text),
      failed: (error) => log.error(`chat ${conversation.id}: no se pudo pasar un mensaje`, error),
    });
  }

  // Something of the conversation changed while a turn is under way.
  async relay(): Promise<void> {
    this.missed = true;
    await this.inbox.relay();
    await this.awaitHeld();
  }

  // A message just sent waits for its writer (#1356): once it can be read,
  // the conversation says so, which wakes this session or its turn.
  private async awaitHeld(): Promise<void> {
    const { db, conversation } = this.init;
    const ms = await heldFor(db, conversation.id, this.login);
    if (ms === null) return;

    clearTimeout(this.holding);
    this.holding = setTimeout(() => changed(db, conversation), ms + 20);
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
      if (!taken.length) {
        await this.awaitHeld();

        return 'nothing';
      }

      // What they asked of the session is done in its place, and a turn is
      // of one mode: what came after waits for it.
      const mode = modeOf(taken[0]!);
      const at = taken.findIndex((m) => isCommand(m) || modeOf(m) !== mode);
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
      if (mode === 'change') return await this.changing(taken);

      await this.rechoose('ask');

      return await this.answers(taken);
    } finally {
      // Between turns, nobody asked for anything.
      this.init.actions?.asking(null);
      this.turning = false;
      this.mode = 'ask';
    }
  }

  // The answers to `taken`: and to what it didn't read while it answered.
  private async answers(taken: ChatMessage[]): Promise<TurnOutcome> {
    let turn = await this.answer(taken, true);
    while (turn.follow?.length) turn = await this.answer(turn.follow, false);

    return turn.outcome;
  }

  // A turn in Cambiar: with the branch's workshop, when nothing else holds
  // it. While something does, the messages wait, and the conversation says
  // what for; the session looks again with each notice, and every poll.
  private async changing(taken: ChatMessage[]): Promise<TurnOutcome> {
    const { db, conversation, change } = this.init;
    const refuse = async (why: string) => {
      await changeRefused(db, conversation, this.login, taken.at(-1)!.n, why);
      await this.settle(taken);

      return 'failed' as const;
    };
    if (!change) return refuse('esta conversación no tiene una rama que ronin pueda cambiar');

    let outcome: TurnOutcome = 'nothing';
    let held: boolean;
    try {
      const why = await change.refused(this.login);
      if (why) return await refuse(why);

      held = await change.hold(async () => {
        this.mode = 'change';
        await this.rechoose('change');
        outcome = await this.answers(taken);
      });
    } catch (error) {
      log.error(`chat ${conversation.id}: no se pudo preparar el cambio`, error);

      return refuse((error as Error).message.split('\n')[0]!);
    }
    if (held) return outcome;

    await this.requeue(taken);
    await waitFor(db, conversation, this.login, await change.holder());

    return 'nothing';
  }

  // One answer of the agent's to `taken`: with their text (`prompted`), or
  // the one the agent opens on its own for what it didn't read.
  private async answer(taken: ChatMessage[], prompted: boolean): Promise<{ outcome: TurnOutcome; follow?: ChatMessage[] }> {
    const { db, conversation, session } = this.init;
    await stopWaiting(db, conversation, this.login);
    // In Cambiar, the record of its change: before anything is written, for a refusal to leave nothing half done.
    const work =
      this.mode === 'change' ? await this.init.change!.begin({ login: this.login, n: taken.at(-1)!.n, request: taken.map((m) => m.text).join('\n\n') }) : null;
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
    this.init.actions?.asking(askedOf(taken, this.login, work !== null));

    let result = await this.ask(taken, prompted, steps, work);
    if (prompted && this.lost(result, steps)) {
      log.info(`chat ${conversation.id}: no se pudo retomar la sesión del agente (${result.reply}); sigue con un contexto nuevo`);
      await this.renew();
      result = await this.ask(taken, true, steps, work);
    }
    // In Cambiar, what it wrote is committed when it answered; stopped or failed, thrown away.
    const committed = work && result.ok && !this.abandoned ? await work.commit(result.reply, (text) => this.agent.ask(text, () => {}, {}, work.onEdit)) : null;
    if (work && !committed) await work.drop(result.interrupted ? 'se detuvo antes del commit' : 'la respuesta no terminó');
    this.live.end();
    // Its last words are the answer; the rest goes with its steps.
    steps.answered(result.reply || this.live.text);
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
      await this.stopped(n, steps, work ? 'Lo que había cambiado se descartó.' : null);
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

    // Without a reply, the last thing it said is its answer.
    const text = [(committed ? committed.text : result.reply.trim()) || this.live.text, committed?.line].filter(Boolean).join('\n\n');
    await updateMessage(db, conversation, n, { text, status: 'done', steps: steps.lines });
    await this.settle(all);
    if (this.abandoned) await this.requeue(unread);

    return { outcome: 'answered', ...(unread.length && !this.abandoned ? { follow: unread } : {}) };
  }

  // The turn itself. One the person stopped before it was asked isn't; an
  // agent that doesn't start is a turn that went wrong.
  private async ask(taken: ChatMessage[], prompted: boolean, steps: StepLog, work: ChangeWork | null): Promise<TurnResult> {
    const hooks: TurnHooks = {
      onText: (text) => {
        const saying = steps.heard(text);
        if (saying) this.live.update(saying);
      },
      onHeard: () => this.inbox.heard(),
    };
    const onStep = (line: string) => steps.add(line);
    const onEdit = work ? (path: string) => work.onEdit(path) : undefined;

    try {
      const text = prompted ? await this.prompt(taken) : null;
      if (this.stoppedBy || this.abandoned) {
        // The turn it opened on its own goes with its process.
        if (!prompted) await this.agent.stop();

        return NOT_ASKED;
      }

      this.inbox.listen(true);

      return await (text === null ? this.agent.follow(onStep, hooks, onEdit) : this.agent.ask(text, onStep, hooks, onEdit));
    } catch (error) {
      log.error(`chat ${this.init.conversation.id}: el turno falló`, error);

      return { ...NOT_ASKED, interrupted: false, reply: (error as Error).message.split('\n')[0]! };
    } finally {
      this.inbox.listen(false);
    }
  }

  private async prompt(taken: ChatMessage[]): Promise<string> {
    const fresh = this.agent.starting;
    if (fresh) this.key = newKey();
    const [messages, moved, said, intro, news, blocked, around] = await Promise.all([
      this.handed(taken),
      this.init.ops.refresh().catch((error: unknown) => {
        log.error(`chat ${this.init.conversation.id}: no se pudo poner al día el código`, error);

        return false;
      }),
      this.said(taken),
      this.knows ? undefined : this.init.intro(),
      this.news(),
      this.blocked(),
      this.around(),
    ]);
    // What it may do in this turn, when it isn't what it was told last: a new context starts in Preguntar.
    const before = intro ? 'ask' : this.toldMode;
    const mode = this.mode === 'change' ? [CHANGE_TEXT, await this.init.change!.subjectRule()] : before === 'change' ? [ASK_AGAIN_TEXT] : [];
    this.toldMode = this.mode;

    return turnText({
      messages,
      key: this.key,
      newKey: fresh,
      intro,
      said,
      moved: moved && this.knows,
      news,
      ...(blocked ? { blocked } : {}),
      ...around,
      mode,
    });
  }

  // Its issue's spec while it goes on (#1121): in a new context, the last of
  // it; in one that goes on, what was said since the last turn.
  // The same of the other parts of a spec (#1209), and the page they write from.
  private async around(): Promise<{ spec?: string; parts?: string; place?: string }> {
    const since = this.knows ? this.specSince : null;
    this.specSince = new Date().toISOString();
    const read = async (what: string, reading: Promise<string | null> | undefined) =>
      (await reading?.catch((error: unknown) => {
        log.error(`chat ${this.init.conversation.id}: no se pudo leer ${what}`, error);

        return null;
      })) || undefined;
    const [spec, parts, place] = await Promise.all([
      read('el spec', this.init.spec?.(since)),
      read('lo que se habló en las otras partes', this.init.parts?.(since)),
      read('en qué parte del spec está', this.init.page?.()),
    ]);

    return { ...(spec ? { spec } : {}), ...(parts ? { parts } : {}), ...(place ? { place } : {}) };
  }

  // Its work's block, read now: another person may have taken it up since the last turn.
  private async blocked(): Promise<string | null> {
    return (
      (await this.init.blocked?.().catch((error: unknown) => {
        log.error(`chat ${this.init.conversation.id}: no se pudo leer si el trabajo está bloqueado`, error);

        return null;
      })) ?? null
    );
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
  // someone else still being written, or to a message its writer can still
  // take back: that one goes whole, with the next turn.
  private async said(taken: ChatMessage[]): Promise<string> {
    const { db, conversation, session } = this.init;
    const after = this.knows ? this.toldN : session.contextFrom;
    const { messages, more } = await listMessages(db, conversation.id, this.login, { after, limit: HISTORY });
    const others = (m: ChatMessage) => m.sessionLogin !== this.login;
    const open = messages.findIndex((m) => (m.status === 'working' || m.held) && others(m));
    const ended = open < 0 ? messages : messages.slice(0, open);
    this.telling = ended.at(-1)?.n ?? this.toldN;

    const asked = new Set(taken.map((m) => m.n));
    // Theirs still waiting comes in a turn of its own, after a request to their session.
    const waiting = (m: ChatMessage) => m.kind === 'person' && !others(m) && ['queued', 'taken', 'told'].includes(m.status);

    return historyOf(
      (this.knows ? ended.filter(others) : messages).filter((m) => m.status !== 'working' && !asked.has(m.n) && !waiting(m) && !m.held),
      more,
    );
  }

  private async handed(messages: ChatMessage[]) {
    const files = await this.init.ops.hand(messages);

    return messages.map((m) => ({ ...m, attachments: m.attachments.map((a) => ({ ...a, file: files.get(a.path) ?? a.path })) }));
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
}
