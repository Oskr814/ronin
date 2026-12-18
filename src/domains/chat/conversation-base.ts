import { newKey } from '@platform/agents/conversation/team-key.js';
import type { LiveText } from '@platform/agents/conversation/live-text.js';
import type { TurnResult } from '@platform/integrations/contract/agent.js';
import { USAGE_LIMIT_PATTERN } from '@platform/integrations/claude/process.js';
import type { AgentChoice, ChatAgent, ChatInit } from './conversation-init.js';
import { freshLine, quotaText, stoppedLine, stoppedText, waitFor } from './lines.js';
import { chatLiveText } from './live-text.js';
import type { StepLog } from './step-log.js';
import { changed, failWorking, requeue, updateMessage, updateSession } from './store.js';
import type { ChatMessage, ChatMode } from './types.js';

// What a person's session of ronin (conversation.ts) keeps while its
// process runs, and the small steps its turns share: what the agent knows,
// what it cost, and how a turn's messages end. Apart only to keep each file
// of a size to read.

export abstract class ChatSessionState {
  protected agent: ChatAgent;
  // Whether the agent has what came before: not in a new context.
  protected knows: boolean;
  // Whether a turn of this process reached it.
  protected heard = false;
  protected first = true;
  protected turning = false;
  // A notice came while the queue was being read: it's read again.
  protected missed = false;
  protected abandoned = false;
  protected stoppedBy: string | null = null;
  // Up to which message the agent knows, and up to which the turn under way tells it.
  protected toldN: number;
  protected telling: number;
  protected costUsd: number;
  protected agentMs: number;
  // What the agent's process said it had cost: each new one counts from zero.
  protected processCost = 0;
  protected key = newKey();
  // Since when the cards' news are told: its session's last turn.
  protected newsSince: string;
  // Since when its issue's spec was told (#1121): the same.
  protected specSince: string;
  // The steps of the answer under way.
  protected steps: StepLog | null = null;
  protected choice: AgentChoice;
  // The mode the agent was last told it's in: the turn says when it changes.
  protected toldMode: ChatMode = 'ask';
  protected readonly live: LiveText;

  constructor(protected readonly init: ChatInit) {
    const { db, conversation, session } = init;
    this.choice = { model: session.model, effort: session.effort, mode: 'ask' };
    this.agent = init.agent(init.resume, this.choice);
    this.knows = init.resume !== null;
    this.toldN = session.toldN;
    this.telling = session.toldN;
    this.costUsd = session.costUsd;
    this.agentMs = session.agentMs;
    this.newsSince = session.activeAt;
    this.specSince = session.activeAt;
    this.live = chatLiveText(db, conversation);
  }

  protected get login(): string {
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

  // Another model or effort chosen since the agent started, or a turn in
  // another mode: it starts again with them, on the same context of its own.
  protected async rechoose(mode: ChatMode = this.choice.mode ?? 'ask'): Promise<void> {
    const chosen = (await this.init.choice?.()) ?? this.choice;
    const now = { model: chosen.model, effort: chosen.effort, mode };
    if (now.model === this.choice.model && now.effort === this.choice.effort && now.mode === this.choice.mode) return;

    this.choice = now;
    const resume = this.knows ? (this.agent.sessionId ?? this.init.resume) : null;
    await this.agent.stop();
    this.agent = this.init.agent(resume, now);
  }

  // A session resumed that doesn't answer its first turn, without a word: it can't be gone on with.
  protected lost(result: TurnResult, steps: StepLog): boolean {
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

  protected async sayFresh(): Promise<void> {
    const { db, conversation } = this.init;
    await freshLine(db, conversation, this.login);
    // Said once, even if the turn goes wrong.
    this.init.session.agentSession = null;
    // The new context counts from zero: the ring goes until its first turn says how full it is.
    await updateSession(db, conversation, this.login, { contextUsed: null, contextWindow: null });
  }

  // What the turn left in the session: only one the agent heard moves its context.
  protected async keep(result: TurnResult, steps: StepLog): Promise<void> {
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
  protected async stopped(n: number, steps: StepLog, extra: string | null = null): Promise<void> {
    const { db, conversation } = this.init;
    const text = [this.live.text, extra].filter(Boolean).join('\n\n');
    if (!this.live.text && !steps.lines.length) return updateMessage(db, conversation, n, { text: stoppedText(this.login), status: 'notice' });

    await updateMessage(db, conversation, n, { text, status: 'done', steps: steps.lines });
    await stoppedLine(db, conversation, this.login);
  }

  protected async settle(messages: ChatMessage[]): Promise<void> {
    for (const m of messages) await updateMessage(this.init.db, this.init.conversation, m.n, { status: 'done' });
  }

  protected requeue(messages: ChatMessage[]): Promise<void> {
    return requeue(
      this.init.db,
      this.init.conversation.id,
      messages.map((m) => m.n),
    );
  }

  // Without quota the messages wait: back to the queue, and the conversation says until when, once.
  protected async waitForQuota(taken: ChatMessage[], until: string): Promise<'quota'> {
    await this.requeue(taken);
    await waitFor(this.init.db, this.init.conversation, this.login, quotaText(until));

    return 'quota';
  }
}
