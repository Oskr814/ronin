import type { Actor, QuotaView } from '../contract/common.js';
import type { AgentCapabilities, AgentIntegration, AgentModel, AgentResult, AgentTask, AgentWorkspace, LiveAgent } from '../contract/agent.js';
import { IntegrationError } from '../contract/errors.js';
import { Failures, FakeClock, fakeActor, type FakeOptions } from './common.js';

// An in-memory agent that keeps the agent role's contract (#501, §10). The
// test scripts what each run answers, and can run its quota out.

export interface FakeAgentOptions extends FakeOptions<AgentCapabilities> {
  clock?: FakeClock;
  // Whether quota() says anything (a subscription) or null (an API key).
  reportsQuota?: boolean;
}

export type ScriptedRun = Partial<AgentResult> | ((task: AgentTask, workspace: AgentWorkspace) => Partial<AgentResult>);

const DEFAULT_CAPS: AgentCapabilities = { sealed: true, actions: true, plugins: true, subagents: true };

// What models() answers until the test says otherwise (#1019).
const EFFORTS = ['low', 'medium', 'high'];
export const FAKE_MODELS: AgentModel[] = [
  { value: 'opus', name: 'Opus', default: true, efforts: EFFORTS },
  { value: 'sonnet', name: 'Sonnet', efforts: EFFORTS },
  { value: 'haiku', name: 'Haiku', efforts: [] },
];

export class FakeAgent implements AgentIntegration {
  readonly kind = 'fake';
  readonly projectFiles = [] as const;
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<AgentCapabilities>;
  readonly failures = new Failures();
  readonly world: FakeAgentWorld;

  /** @internal */ readonly clock: FakeClock;
  /** @internal */ readonly script: ScriptedRun[] = [];
  /** @internal */ readonly runs: { task: AgentTask; workspace: AgentWorkspace }[] = [];
  /** @internal */ exhaustedUntil: Date | null = null;
  /** @internal */ used = 0;
  /** @internal */ modelList: AgentModel[] = FAKE_MODELS;
  private readonly reportsQuota: boolean;

  constructor(opts: FakeAgentOptions = {}) {
    this.connectionId = opts.connectionId ?? 'conn-agent';
    this.clock = opts.clock ?? new FakeClock();
    this.capabilities = { ...DEFAULT_CAPS, ...opts.capabilities };
    this.actor = fakeActor(opts.actor ?? { profile: 'service_account' }, { id: 'ronin-agent' });
    this.reportsQuota = opts.reportsQuota ?? true;
    this.world = new FakeAgentWorld(this);
  }

  async run(task: AgentTask, workspace: AgentWorkspace): Promise<AgentResult> {
    this.failures.check('run');

    const missing = Object.entries(task.needs ?? {}).filter(([cap, needed]) => needed && !this.capabilities[cap as keyof AgentCapabilities]);
    if (missing.length > 0) throw new IntegrationError('unsupported', `el agente no tiene ${missing.map(([cap]) => cap).join(', ')}`);

    this.refreshQuota();
    if (this.exhaustedUntil) throw new IntegrationError('quota_exhausted', 'se acabó la cuota del agente', { resetAt: this.exhaustedUntil });

    const next = this.script.shift() ?? {};
    const scripted = typeof next === 'function' ? next(task, workspace) : next;
    const result: AgentResult = {
      status: 'succeeded',
      output: '',
      transcriptRef: `transcripts/${task.runId}.jsonl`,
      costUsd: 0.01,
      durationMs: 1000,
      ...scripted,
    };
    this.runs.push({ task, workspace });
    this.clock.advance(result.durationMs);

    return result;
  }

  async quota(): Promise<QuotaView | null> {
    this.failures.check('quota');
    if (!this.reportsQuota) return null;

    this.refreshQuota();

    return { exhausted: this.exhaustedUntil !== null, used: this.exhaustedUntil ? 1 : this.used, resetAt: this.exhaustedUntil };
  }

  async models(): Promise<AgentModel[]> {
    this.failures.check('models');

    return this.modelList.map((m) => ({ ...m, efforts: [...m.efforts] }));
  }

  // A conversation isn't scripted here: the tests of one script its turns (conversation/__tests__).
  live(): LiveAgent {
    throw new IntegrationError('unsupported', 'el agente falso no conversa');
  }

  async sessionKept(): Promise<boolean> {
    return false;
  }

  private refreshQuota(): void {
    if (this.exhaustedUntil && this.clock.now() >= this.exhaustedUntil) {
      this.exhaustedUntil = null;
      this.used = 0;
    }
  }
}

export class FakeAgentWorld {
  constructor(private readonly fake: FakeAgent) {}

  // What the next runs answer, in order; after them, a run that succeeds.
  script(...runs: ScriptedRun[]): void {
    this.fake.script.push(...runs);
  }

  // The quota runs out until resetAt (by default, five hours from now).
  exhaustQuota(resetAt?: Date): Date {
    const until = resetAt ?? new Date(this.fake.clock.now().getTime() + 5 * 3600_000);
    this.fake.exhaustedUntil = until;

    return until;
  }

  setUsage(used: number): void {
    this.fake.used = used;
  }

  // What models() answers from now on.
  setModels(models: AgentModel[]): void {
    this.fake.modelList = models;
  }

  // What it was asked to run.
  runs(): { task: AgentTask; workspace: AgentWorkspace }[] {
    return [...this.fake.runs];
  }
}
