import type { LiveAgent, LiveAgentOptions, TurnResult } from '@platform/integrations/contract/agent.js';
import { repoAgent } from '../repo-agent.js';

// The agent of a conversation (#841): a process for each turn, which
// resumes the agent's session where the last one left it (--resume), and
// ends with the turn. Nothing waits between messages: the next one starts
// another process, also after ronin restarts. The process is the repo's
// agent's (LiveAgent, #921), whichever it is.

// The agent's options; its session to resume goes on the agent, not here.
// Its config directory has to outlive each process: the session is kept there.
export type TurnAgentOptions = Omit<LiveAgentOptions, 'resume' | 'configDir'> & { configDir: string };

// What a turn's process is, for a test to stand in for it.
export type TurnProcess = Pick<LiveAgent, 'sessionId' | 'start' | 'ask' | 'stop'>;

export class TurnAgent {
  private current: TurnProcess | null = null;
  private session: string | null;

  constructor(
    private readonly opts: TurnAgentOptions,
    // The agent's session from an earlier turn: null to start a new one.
    resume: string | null,
    private readonly make: (opts: LiveAgentOptions) => TurnProcess = (o) => repoAgent().live(o),
  ) {
    this.session = resume;
  }

  // The agent's session, as its last turn left it: what the next resumes.
  get sessionId(): string | null {
    return this.session;
  }

  get busy(): boolean {
    return this.current !== null;
  }

  // One turn: starts the process, asks, and ends it. A process that
  // doesn't start throws; one that goes half-way answers not ok.
  async ask(text: string, onStep: (line: string) => void): Promise<TurnResult> {
    if (this.current) return { ok: false, reply: 'el agente todavía está con el turno anterior', costUsd: null, durationMs: 0, interrupted: false };

    const agent = this.make({ ...this.opts, ...(this.session ? { resume: this.session } : {}) });
    this.current = agent;
    try {
      await agent.start();
      const result = await agent.ask(text, onStep);
      if (agent.sessionId) this.session = agent.sessionId;

      return result;
    } finally {
      this.current = null;
      await agent.stop().catch(() => {});
    }
  }

  // Ends the turn under way, if any: it answers not ok.
  async stop(): Promise<void> {
    await this.current?.stop();
  }
}
