import type { LiveAgent, LiveAgentOptions, TurnHooks, TurnResult } from '@platform/integrations/contract/agent.js';
import { repoAgent } from '../repo-agent.js';

// The agent of a conversation (#841): a process for each turn, which
// resumes the agent's session where the last one left it (--resume), and
// ends with the turn. Nothing waits between messages: the next one starts
// another process, also after ronin restarts. The process is the repo's
// agent's (LiveAgent, #921), whichever it is.
//
// With `idleMs` (#931), the process stays up between turns, so the next
// message doesn't pay for starting it: it ends after that long without a
// turn, and the next one starts another that resumes the session. While
// it's up, a message can reach the turn under way (tell).

// The agent's options; its session to resume goes on the agent, not here.
// Its config directory has to outlive each process: the session is kept there.
export type TurnAgentOptions = Omit<LiveAgentOptions, 'resume' | 'configDir'> & { configDir: string };

// What a turn's process is, for a test to stand in for it.
export type TurnProcess = Pick<LiveAgent, 'sessionId' | 'start' | 'ask' | 'stop'> &
  Partial<Pick<LiveAgent, 'tell' | 'follow' | 'interrupt' | 'compact' | 'onExit'>>;

const refused = (reply: string): TurnResult => ({ ok: false, reply, costUsd: null, durationMs: 0, interrupted: false });

export class TurnAgent {
  private current: TurnProcess | null = null;
  private turning = false;
  // Told to stop since the turn began.
  private halted: 'interrupted' | 'stopped' | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private session: string | null;

  constructor(
    private readonly opts: TurnAgentOptions,
    // The agent's session from an earlier turn: null to start a new one.
    resume: string | null,
    private readonly make: (opts: LiveAgentOptions) => TurnProcess = (o) => repoAgent().live(o),
    private readonly keep: { idleMs?: number } = {},
  ) {
    this.session = resume;
  }

  // The agent's session, as its last turn left it: what the next resumes.
  get sessionId(): string | null {
    return this.session;
  }

  get busy(): boolean {
    return this.turning;
  }

  // Whether the next turn starts a process: what was said to the last one, it doesn't keep (#931).
  get starting(): boolean {
    return this.current === null;
  }

  // One turn: in the process that's up, or one started for it. A process
  // that doesn't start throws; one that goes half-way answers not ok.
  // `onEdit`: each file it changes, when it may (`access: 'edit'`).
  async ask(text: string, onStep: (line: string) => void, hooks: TurnHooks = {}, onEdit?: (path: string) => void): Promise<TurnResult> {
    if (this.turning) return refused('el agente todavía está con el turno anterior');

    return this.turn((agent) => agent.ask(text, onStep, onEdit, hooks));
  }

  // A message for the turn under way (#931): false when there's none, or
  // the agent can't take it now; then it goes with the next turn.
  tell(text: string): boolean {
    return this.turning && this.current?.tell ? this.current.tell(text) : false;
  }

  // The turn the agent opened on its own for what the last one didn't read (TurnResult.unheard).
  async follow(onStep: (line: string) => void, hooks: TurnHooks = {}, onEdit?: (path: string) => void): Promise<TurnResult> {
    if (this.turning) return refused('el agente todavía está con el turno anterior');
    const follow = this.current?.follow;
    if (!follow) return refused('no hay un turno que seguir');

    return this.turn((agent) => follow.call(agent, onStep, onEdit, hooks));
  }

  // The session goes on with a summary of what came before (#1079): a turn
  // of its own, in the process that's up or one that resumes it.
  async compact(): Promise<TurnResult> {
    if (this.turning) return refused('el agente todavía está con el turno anterior');

    return this.turn((agent) => (agent.compact ? agent.compact() : Promise.resolve(refused('este agente no compacta su contexto'))));
  }

  // Stops the turn under way; the process, if it stays up, goes on (#931).
  // While the process is still starting (#1079), what it was going to be
  // asked isn't: the turn ends as interrupted.
  interrupt(): void {
    if (!this.turning) return;
    this.halted ??= 'interrupted';
    this.current?.interrupt?.();
  }

  // Ends the process, and the turn under way: it answers not ok.
  async stop(): Promise<void> {
    this.halted = 'stopped';
    this.clearIdle();
    const agent = this.current;
    this.current = null;
    await agent?.stop().catch(() => {});
  }

  private async turn(run: (agent: TurnProcess) => Promise<TurnResult>): Promise<TurnResult> {
    this.clearIdle();
    this.turning = true;
    this.halted = null;
    let result: TurnResult | null = null;
    try {
      const agent = this.current ?? (await this.started());
      if (this.halted === 'stopped') {
        await agent.stop().catch(() => {});
        return refused('el agente se detuvo antes de responder');
      }
      result = this.halted === 'interrupted' ? { ...refused(''), interrupted: true } : await run(agent);
      if (agent.sessionId) this.session = agent.sessionId;

      return result;
    } finally {
      this.turning = false;
      // Stopped with something it didn't read, the process goes: nothing of it answers it by surprise later.
      if (!this.keep.idleMs || (result?.interrupted && result.unheard)) await this.stop();
      // What it didn't read comes in a turn of its own, right away: no waiting to end it.
      else if (!result?.unheard) this.idle = setTimeout(() => void this.stop(), this.keep.idleMs);
    }
  }

  private async started(): Promise<TurnProcess> {
    const agent = this.make({ ...this.opts, ...(this.session ? { resume: this.session } : {}) });
    this.current = agent;
    agent.onExit?.(() => {
      if (this.current === agent) this.current = null;
    });
    try {
      await agent.start();
    } catch (error) {
      this.current = null;
      await agent.stop().catch(() => {});
      throw error;
    }

    return agent;
  }

  private clearIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
  }
}
