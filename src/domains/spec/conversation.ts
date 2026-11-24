import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { TurnResult } from '@platform/agents/live-claude.js';
import { USAGE_LIMIT_PATTERN } from '@platform/integrations/claude/process.js';
import {
  addMessage,
  failWorking,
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
import { readAnswer, splitWrites, turnText } from './turn.js';

// A spec's conversation while its process runs (#772): it takes the team's
// messages, all those queued since the last answer as one turn, gives them
// to the agent, keeps what it wrote inside the spec's folder and throws
// away the rest, and writes ronin's answer. daemon.ts wires it to the
// agent, the checkout and the bus; this is the part a test drives.

export interface SpecAgent {
  readonly busy: boolean;
  readonly sessionId: string | null;
  ask(text: string, onStep: (line: string) => void): Promise<TurnResult>;
}

// The checkout, as the conversation works on it (live-edit's checkout.ts,
// as its user).
export interface SpecOps {
  snapshot(): Promise<string>;
  changedPaths(from: string, to: string): Promise<string[]>;
  restore(tree: string, paths: string[]): Promise<void>;
  // The draft against the base: the spec folder's files.
  draft(tree: string, changedIn: Map<string, number>): Promise<SpecFile[]>;
  // The attachments of these messages, where the agent can read them.
  hand(messages: SpecMessage[]): Promise<Map<string, string>>;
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
}

export type TurnOutcome = 'answered' | 'nothing' | 'quota' | 'failed';

const STEP_PERSIST_MS = 1500;

export class SpecConversation {
  private discarded: string[] = [];
  private turns = 0;
  private costBase: number;
  private agentMs: number;
  private readonly changedIn = new Map<string, number>();
  private lastActive = Date.now();
  // The process is going (stopped, or the runner): the turn under way isn't an answer.
  private abandoned: 'stopped' | 'cut' | null = null;

  constructor(private readonly init: ConversationInit) {
    this.costBase = init.session.costUsd;
    this.agentMs = init.session.agentMs;
    for (const f of init.session.files) if (f.changedIn !== null) this.changedIn.set(f.path, f.changedIn);
  }

  // The last message, either side's, for the idle close.
  get activeAt(): number {
    return this.lastActive;
  }

  // What an earlier process left half-way: its answer failed; the messages
  // it had taken go again with the next turn.
  async recover(): Promise<void> {
    await failWorking(this.init.db, this.init.session.id);
  }

  // Before stopping the agent: the turn under way, if any, ends as `why` says.
  abandon(why: 'stopped' | 'cut'): void {
    this.abandoned = why;
  }

  // One turn, if there's something queued.
  async turn(): Promise<TurnOutcome> {
    const { db, session, agent, ops } = this.init;
    const first = this.turns === 0;
    const taken = await takeQueued(db, session.id, { retake: first });
    if (!taken.length) return 'nothing';

    this.lastActive = Date.now();
    const waiting = await this.init.quotaWait();
    if (waiting) {
      await this.waitForQuota(taken, waiting);
      return 'quota';
    }

    this.turns++;
    const n = await addMessage(db, session, { author: RONIN, text: '', status: 'working' });
    const steps: string[] = [];
    let persisted = 0;
    const onStep = (line: string) => {
      steps.push(line);
      if (Date.now() - persisted < STEP_PERSIST_MS) return;
      persisted = Date.now();
      void updateMessage(db, session, n, { steps }).catch(() => {});
    };

    let result: TurnResult;
    let before: string;
    try {
      const files = await ops.hand(taken);
      before = await ops.snapshot();
      const resumed = first && session.agentSession !== null;
      const text = turnText({
        messages: taken.map((m) => ({ author: m.author, text: m.text, attachments: m.attachments.map((a) => ({ ...a, file: files.get(a.path) ?? a.path })) })),
        discarded: this.discarded,
        ...(first && !resumed ? { intro: await this.init.intro() } : {}),
        resumed,
      });
      result = await agent.ask(text, onStep);
    } catch (error) {
      log.error(`spec ${session.issueKey}: el turno falló`, error);
      await this.fail(taken, n, steps, (error as Error).message.split('\n')[0]!);
      return 'failed';
    }

    if (this.abandoned) {
      await this.cut(taken, n, steps);
      return 'failed';
    }
    if (!result.ok && USAGE_LIMIT_PATTERN.test(result.reply)) {
      await updateMessage(db, session, n, { status: 'failed', steps });
      await this.waitForQuota(taken, 'cuando vuelva la cuota');
      return 'quota';
    }
    if (!result.ok && !result.interrupted) {
      await this.fail(taken, n, steps, result.reply || 'el agente no respondió');
      return 'failed';
    }

    // What it wrote outside the spec's folder goes, and it's told with the next turn.
    const after = await ops.snapshot();
    const { inside, outside } = splitWrites(await ops.changedPaths(before, after), session.specDir);
    if (outside.length) await ops.restore(before, outside);
    this.discarded = outside;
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

    return 'answered';
  }

  // The process starts again with a new agent: its cost starts at zero.
  rebase(costUsd: number): void {
    this.costBase = costUsd;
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
