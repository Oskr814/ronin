import { listUsage, recordRateLimit, recordUsageLimitHit } from '@platform/claude/claude-usage.js';
import { asideLoginError, loginBack, loginLostError, recordLoginLost } from '@platform/agents/agent-login.js';
import { quotaFor, recordQuota } from '@platform/quotas/quotas.js';
import { actorOf, type Actor, type QuotaView } from '../contract/common.js';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { host } from '@platform/host/host.js';
import type {
  AgentCapabilities,
  AgentIntegration,
  AgentModel,
  AgentRemote,
  AgentResult,
  AgentStats,
  AgentTask,
  AgentWorkspace,
  LiveAgent,
  LiveAgentOptions,
} from '../contract/agent.js';
import { IntegrationError } from '../contract/errors.js';
import type { ActorProfile } from '@platform/db/schema.js';
import { claudeArgs, claudeEnv, ClaudeTokenMissingError, spawnClaude, type ClaudeArgsOptions, type ClaudeOutcome } from './process.js';
import { withClaudeConfig } from './claude-config.js';
import { claudeQuotaKey } from './quota.js';
import { LiveClaude } from './live.js';
import { claudeModel, claudeSubagentModels } from './model-name.js';
import { readClaudeModels } from './models.js';
import { claudeGatewayOf } from '@platform/claude/claude-tokens.js';
import { GATEWAY_LIMIT_PATTERN, GATEWAY_RETRY_MS, gatewayModels } from './gateway.js';

// The Claude agent behind the agent role's contract (#501, §4): a Claude
// account, a subscription, running `claude -p` (process.ts). Everything
// comes from its connection (connections.config: account, claudeConfigDir),
// nothing from the active repo or ronin's config, so the registry of
// connections can build one per agent connection.
//
// Its quota is the account's in the registry (quota.ts): while it's out,
// run() doesn't start (quota_exhausted with the reset), and a run the limit
// cuts halfway says the same.

export interface ClaudeAgentOptions {
  connectionId: string;
  // The account (claude:<account> in the registry), and its config
  // directory: its `claude login` when it runs as root, the place its usage
  // is kept under. '' is Claude Code's default.
  account: string;
  claudeConfigDir?: string;
  // A workspace's agent goes as a service account; a dev's own, as the dev.
  profile?: ActorProfile;
  capabilities?: Partial<AgentCapabilities>;
  command?: string;
  // How long a run may take, unless the task says.
  timeoutMs?: number;
  // The environment a run starts from: with `sealed`, only what its tools need of it.
  baseEnv?: NodeJS.ProcessEnv;
  now?: () => Date;
}

const DEFAULT_CAPS: AgentCapabilities = { sealed: true, actions: true, plugins: true, subagents: true };

// What claude loads on its own from the folder it runs in.
export const CLAUDE_PROJECT_FILES = ['.claude', 'CLAUDE.md'] as const;
const DEFAULT_TIMEOUT_MS = 30 * 60_000;

export class ClaudeAgent implements AgentIntegration {
  readonly kind = 'claude';
  readonly projectFiles = CLAUDE_PROJECT_FILES;
  readonly compacts = true;
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<AgentCapabilities>;
  private readonly account: string;
  private readonly claudeConfigDir: string;
  private readonly command: string;
  private readonly timeoutMs: number;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly now: () => Date;

  constructor(opts: ClaudeAgentOptions) {
    this.connectionId = opts.connectionId;
    this.account = opts.account;
    this.claudeConfigDir = opts.claudeConfigDir ?? '';
    this.actor = actorOf(opts.profile ?? 'service_account', { id: opts.account, login: opts.account });
    this.capabilities = { ...DEFAULT_CAPS, ...opts.capabilities };
    this.command = opts.command ?? 'claude';
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.baseEnv = opts.baseEnv ?? process.env;
    this.now = opts.now ?? (() => new Date());
  }

  async run(task: AgentTask, workspace: AgentWorkspace): Promise<AgentResult> {
    const missing = Object.entries(task.needs ?? {}).filter(([cap, needed]) => needed && !this.capabilities[cap as keyof AgentCapabilities]);
    if (missing.length > 0) throw new IntegrationError('unsupported', `Claude · ${this.account} no tiene ${missing.map(([cap]) => cap).join(', ')}`);

    await this.requireQuota();

    const label = task.label ?? `run ${task.runId}`;
    const stats: AgentStats = {};
    const env = claudeEnv(this.baseEnv, workspace.env ?? {}, this.capabilities.sealed);
    // Its subagents' sizes in Claude's names (#1048).
    if (task.subagentsFile) await claudeSubagentModels(task.subagentsFile);
    const run = {
      // A size of ronin's in Claude's names (#1048).
      ...(task.model ? { model: claudeModel(task.model) } : {}),
      ...(task.effort ? { effort: task.effort } : {}),
      ...(task.subagentsFile ? { agentsFile: task.subagentsFile } : {}),
      ...(task.mcpConfigFile ? { mcpConfigFile: task.mcpConfigFile } : {}),
      ...(task.pluginDir ? { pluginDir: task.pluginDir } : {}),
      noTools: task.tools === 'none',
      ...(task.session?.resume ? { resume: task.session.resume, ...(task.session.fork ? { fork: true } : {}) } : {}),
    };
    const started = this.now().getTime();

    const outcome =
      (workspace.remote ? await this.elsewhere(workspace.remote, run, task, stats) : null) ??
      (await this.spawn(label, workspace, env, claudeArgs(task.prompt, run), task, stats));
    const durationMs = Math.max(0, this.now().getTime() - started);

    if (outcome.kind === 'limit') {
      throw new IntegrationError('quota_exhausted', `la cuenta de Claude ${this.account} se quedó sin cuota`, { resetAt: new Date(outcome.reset.resetAt) });
    }
    if (outcome.kind === 'login') throw await this.loginLostFor(task);
    // A gateway that turned the key down for its limit (#1302): a 429 or a
    // budget gone. It says no reset: the account waits and is tried again.
    if (outcome.kind === 'failed' && GATEWAY_LIMIT_PATTERN.test(outcome.message) && (await claudeGatewayOf(this.account))) {
      const resetAt = new Date(this.now().getTime() + GATEWAY_RETRY_MS);
      const measuredAt = this.now().toISOString();
      await recordQuota({ resource: claudeQuotaKey(this.account), state: 'exhausted', source: 'claude-gateway', resetAt: resetAt.toISOString(), measuredAt });
      throw new IntegrationError('quota_exhausted', `el gateway de ${this.account} no acepta más llamadas: ${outcome.message}`, { resetAt });
    }
    if (outcome.kind === 'succeeded') await loginBack('claude', this.account, this.now());

    return {
      status: outcome.kind,
      output: outcome.output,
      ...(outcome.kind === 'succeeded' ? {} : { error: outcome.message }),
      // The session: its transcript, under the account's config, by its id.
      transcriptRef: stats.sessionId ?? null,
      durationMs,
    };
  }

  // The account's quota: out until its reset, and how full its fullest
  // window was at the last measurement.
  async quota(): Promise<QuotaView | null> {
    const quota = await quotaFor(claudeQuotaKey(this.account), this.now());
    if (quota.state === 'exhausted') return { exhausted: true, used: 1, resetAt: quota.resetAt ? new Date(quota.resetAt) : null };

    const usage = (await listUsage()).find((u) => u.account === this.account);
    const windows = [usage?.fiveHour, usage?.sevenDay].filter((w) => w !== undefined && Date.parse(w.resetsAt) > this.now().getTime());
    const used = windows.length > 0 ? Math.max(...windows.map((w) => w!.utilization)) : null;

    return { exhausted: false, used, resetAt: null };
  }

  // What `initialize` of a claude in stream-json answers (#1019), before
  // any turn: no quota spent.
  async models(): Promise<AgentModel[]> {
    // A gateway's (#1302): what it lists, by HTTP.
    const gateway = await claudeGatewayOf(this.account);
    if (gateway) {
      try {
        return await gatewayModels(gateway);
      } catch (error) {
        throw new IntegrationError('unsupported', `no se pudieron leer los modelos de ${this.account}: ${(error as Error).message}`, { cause: error });
      }
    }

    try {
      return await readClaudeModels({ account: this.account, claudeConfigDir: this.claudeConfigDir, command: this.command, baseEnv: this.baseEnv });
    } catch (error) {
      throw new IntegrationError('unsupported', `no se pudieron leer los modelos de ${this.account}: ${(error as Error).message}`, { cause: error });
    }
  }

  live(opts: LiveAgentOptions): LiveAgent {
    return new LiveClaude({
      ...opts,
      command: this.command,
      account: this.account,
      claudeConfigDir: this.claudeConfigDir,
      onLoginLost: () => void this.loginLost(),
    });
  }

  // claude keeps each session under projects/<the folder it ran in>/, in
  // the directory the conversation keeps, when it went as an agent's user,
  // or in the account's own config, when it went as ronin's.
  async sessionKept(id: string, dir: string): Promise<boolean> {
    for (const config of [dir, this.claudeConfigDir || join(homedir(), '.claude')]) {
      const projects = join(config, 'projects');
      const folders = await readdir(projects).catch(() => [] as string[]);
      for (const folder of folders) if (await host().fs.exists(join(projects, folder, `${id}.jsonl`))) return true;
    }

    return false;
  }

  // How this account signs in again (agent-login.ts): its token, in Ajustes.
  loginHint(): string {
    return `Saca un token nuevo con \`claude setup-token\` (con Docker, \`docker compose exec ronin claude setup-token\`) y pégalo en Ajustes → Workspaces → Claude, en la cuenta ${this.account}: se quita el anterior y se pega el nuevo.`;
  }

  // A run's lost login waits on the account; a call aside's only fails (#994).
  private async loginLostFor(task: AgentTask, cause?: unknown) {
    if (task.aside) return asideLoginError('claude', this.account, cause);

    return loginLostError('claude', this.account, await this.loginLost(), cause);
  }

  private loginLost() {
    return recordLoginLost('claude', this.account, this.loginHint(), this.now());
  }

  private async requireQuota(): Promise<void> {
    const quota = await quotaFor(claudeQuotaKey(this.account), this.now());
    if (quota.state !== 'exhausted') return;
    if (quota.reason === 'login') throw loginLostError('claude', this.account, { resetAt: quota.resetAt!, hint: this.loginHint() });

    throw new IntegrationError('quota_exhausted', `la cuenta de Claude ${this.account} no tiene cuota`, {
      resetAt: quota.resetAt ? new Date(quota.resetAt) : null,
    });
  }

  // On another machine (#1340), which has no database: what it says of the
  // account's usage is written here. Null when it has to run here.
  private async elsewhere(remote: AgentRemote, run: ClaudeArgsOptions, task: AgentTask, stats: AgentStats): Promise<ClaudeOutcome | null> {
    const outcome = await remote(
      {
        account: this.account,
        prompt: task.prompt,
        ...(run.model ? { model: run.model } : {}),
        ...(run.effort ? { effort: run.effort } : {}),
        ...(run.agentsFile ? { subagents: await readFile(run.agentsFile, 'utf8') } : {}),
        plugins: run.pluginDir !== undefined,
        noTools: run.noTools === true,
        timeoutMs: task.maxDurationMs ?? this.timeoutMs,
        ...(task.session ? { session: task.session } : {}),
      },
      async (event) => {
        if (event.type === 'step') task.onStep?.(event.step);
        else if (event.type === 'rate') await recordRateLimit(this.claudeConfigDir, event.info);
        else {
          Object.assign(stats, event.stats);
          task.onStats?.(event.stats);
        }
      },
    );
    if (!outcome || outcome.kind === 'unable') return null;
    if (outcome.kind !== 'limit') return outcome;

    return { kind: 'limit', output: outcome.output, message: outcome.message, reset: await recordUsageLimitHit(this.claudeConfigDir, outcome.hint) };
  }

  private async spawn(
    label: string,
    workspace: AgentWorkspace,
    env: NodeJS.ProcessEnv,
    args: string[],
    task: AgentTask,
    stats: AgentStats,
  ): Promise<ClaudeOutcome> {
    const sink = {
      step: (step: Parameters<NonNullable<AgentTask['onStep']>>[0]) => task.onStep?.(step),
      result: (result: AgentStats) => {
        Object.assign(stats, result);
        task.onStats?.(result);
      },
    };

    try {
      // A conversation's run keeps its config, where the agent's session lives, for the next.
      const keep = task.session ? { dir: task.session.dir } : {};
      return await withClaudeConfig(
        this.account,
        this.claudeConfigDir || undefined,
        workspace.runAs,
        env,
        label,
        (runEnv) =>
          spawnClaude({
            command: this.command,
            cwd: workspace.path,
            args,
            env: runEnv,
            claudeConfigDir: this.claudeConfigDir,
            label,
            timeoutMs: task.maxDurationMs ?? this.timeoutMs,
            ...(workspace.runAs ? { runAs: workspace.runAs } : {}),
            ...(workspace.onSpawn ? { onSpawn: workspace.onSpawn } : {}),
            ...(workspace.signal ? { signal: workspace.signal } : {}),
            sink,
          }),
        keep,
      );
    } catch (error) {
      if (error instanceof ClaudeTokenMissingError) throw await this.loginLostFor(task, error);
      // claude itself can't start here (not installed, not executable).
      throw new IntegrationError('unsupported', `no se pudo arrancar ${this.command}: ${(error as Error).message}`, { cause: error });
    }
  }
}
