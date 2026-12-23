import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { quotaFor } from '@platform/quotas/quotas.js';
import { actorOf, type Actor, type QuotaView } from '../contract/common.js';
import type {
  AgentCapabilities,
  AgentIntegration,
  AgentMcpConfig,
  AgentModel,
  AgentResult,
  AgentStats,
  AgentSubagents,
  AgentTask,
  AgentWorkspace,
  LiveAgent,
  LiveAgentOptions,
} from '../contract/agent.js';
import { IntegrationError } from '../contract/errors.js';
import type { ActorProfile } from '@platform/db/schema.js';
import { accountHome, CodexLoginMissingError, withCodexHome } from './home.js';
import { agentGatewayOf } from '@platform/claude/claude-tokens.js';
import { agentGatewayModels, GATEWAY_LIMIT_PATTERN, GATEWAY_RETRY_MS } from '../claude/gateway.js';
import { asideLoginError, loginBack, loginLostError, recordLoginLost } from '@platform/agents/agent-login.js';
import { codexEnv, codexExecArgs, codexModel, spawnCodex, type CodexOutcome } from './process.js';
import { codexQuotaKey, readSessionRateLimits, readSessionTokens, recordCodexLimit, recordCodexUsage, type CodexRateLimits } from './quota.js';
import { LiveCodex } from './live.js';
import { withAccountAppServer } from './app-server.js';
import { codexSizes, listCodexModels } from './models.js';
import type { ModelSize } from '@platform/config/model-size.js';

// The Codex agent behind the agent role's contract (#921): a Codex account
// (its `codex login`, in its CODEX_HOME), running `codex exec --json`
// (process.ts) in a CODEX_HOME made for each run (home.ts), with ronin's
// skills, the task's subagents and MCP servers. Everything comes from its
// connection (connections.config: account, codexHome, models), like
// Claude's.
//
// Its quota is the account's in the registry (quota.ts): while it's out,
// run() doesn't start, and a run the limit cuts says the same.

export interface CodexAgentOptions {
  connectionId: string;
  account: string;
  // Where its `codex login` is: '' is CODEX_HOME's, or ~/.codex.
  codexHome?: string;
  // The connection's own model for each of ronin's sizes (large, medium,
  // small, or the Claude name it used to be): over what `listed` gives.
  models?: Record<string, string>;
  // The account's models as ronin read them last (#1019): medium and small
  // run on its small one (#1048). Read when a run starts.
  listed?: () => Promise<readonly AgentModel[]>;
  profile?: ActorProfile;
  capabilities?: Partial<AgentCapabilities>;
  command?: string;
  timeoutMs?: number;
  baseEnv?: NodeJS.ProcessEnv;
  now?: () => Date;
}

const DEFAULT_CAPS: AgentCapabilities = { sealed: true, actions: true, plugins: true, subagents: true };
const DEFAULT_TIMEOUT_MS = 30 * 60_000;

// What codex loads on its own from the folder it runs in and up to its
// repo's root: its instructions, its project config, its skills.
export const CODEX_PROJECT_FILES = ['AGENTS.md', 'AGENTS.override.md', '.codex', '.agents'] as const;

async function readJson<T>(file: string | undefined): Promise<T | undefined> {
  if (!file) return undefined;

  return JSON.parse(await readFile(file, 'utf8')) as T;
}

// Whether a session's file is somewhere under `dir` (codex keeps them as
// sessions/<year>/<month>/<day>/rollout-<when>-<id>.jsonl).
async function hasSession(dir: string, id: string, depth = 0): Promise<boolean> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(`${id}.jsonl`)) return true;
    if (entry.isDirectory() && depth < 4 && (await hasSession(join(dir, entry.name), id, depth + 1))) return true;
  }

  return false;
}

export class CodexAgent implements AgentIntegration {
  readonly kind = 'codex';
  readonly projectFiles = CODEX_PROJECT_FILES;
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<AgentCapabilities>;
  private readonly account: string;
  private readonly codexHome: string;
  private readonly modelMap: Record<string, string>;
  private readonly listed: () => Promise<readonly AgentModel[]>;
  private sized: Promise<Partial<Record<ModelSize, string>>> | null = null;
  private readonly command: string;
  private readonly timeoutMs: number;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly now: () => Date;

  constructor(opts: CodexAgentOptions) {
    this.connectionId = opts.connectionId;
    this.account = opts.account;
    this.codexHome = opts.codexHome ?? '';
    this.modelMap = opts.models ?? {};
    this.listed = opts.listed ?? (async () => []);
    this.actor = actorOf(opts.profile ?? 'service_account', { id: opts.account, login: opts.account });
    this.capabilities = { ...DEFAULT_CAPS, ...opts.capabilities };
    this.command = opts.command ?? 'codex';
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.baseEnv = opts.baseEnv ?? process.env;
    this.now = opts.now ?? (() => new Date());
  }

  async run(task: AgentTask, workspace: AgentWorkspace): Promise<AgentResult> {
    const missing = Object.entries(task.needs ?? {}).filter(([cap, needed]) => needed && !this.capabilities[cap as keyof AgentCapabilities]);
    if (missing.length > 0) throw new IntegrationError('unsupported', `Codex · ${this.account} no tiene ${missing.map(([cap]) => cap).join(', ')}`);

    await this.requireQuota();

    const label = task.label ?? `run ${task.runId}`;
    const stats: AgentStats = {};
    const noTools = task.tools === 'none';
    const setup = {
      // A plain call to the model reads at most; any other run, as Claude's.
      sandbox: noTools ? ('read-only' as const) : ('danger-full-access' as const),
      ...(task.effort ? { effort: task.effort } : {}),
      ...(task.pluginDir && !noTools ? { pluginDir: task.pluginDir } : {}),
      ...(noTools ? {} : { subagents: await readJson<AgentSubagents>(task.subagentsFile), mcp: await readJson<AgentMcpConfig>(task.mcpConfigFile) }),
    };
    const sizes = await this.sizes();
    const gateway = Boolean(await agentGatewayOf('codex', this.account));
    const model = codexModel(task.model, sizes, gateway);
    const args = codexExecArgs({
      ...(model ? { model } : {}),
      ...(task.session?.resume ? { resume: task.session.resume, ...(task.session.fork ? { fork: true } : {}) } : {}),
      bypass: !noTools,
    });
    const started = this.now().getTime();

    let outcome: CodexOutcome;
    // What the run's session measured of the account (#1004), read before its home goes.
    const measured: { limits?: CodexRateLimits | null } = {};
    try {
      outcome = await withCodexHome(
        {
          account: this.account,
          home: this.codexHome,
          ...(workspace.runAs ? { runAs: workspace.runAs } : {}),
          label,
          setup,
          mapModel: (m) => codexModel(m, sizes, gateway),
          ...(task.session ? { keep: { dir: task.session.dir } } : {}),
        },
        async (codexHome, extra) => {
          const resumed = task.session?.resume;
          const usedBefore = resumed ? await readSessionTokens([codexHome, accountHome(this.codexHome)], resumed) : undefined;

          const ended = await spawnCodex({
            command: this.command,
            cwd: workspace.path,
            args,
            prompt: task.prompt,
            env: codexEnv(this.baseEnv, { ...(workspace.env ?? {}), ...extra, CODEX_HOME: codexHome }, this.capabilities.sealed),
            label,
            timeoutMs: task.maxDurationMs ?? this.timeoutMs,
            ...(usedBefore ? { usedBefore } : {}),
            ...(workspace.runAs ? { runAs: workspace.runAs } : {}),
            ...(workspace.onSpawn ? { onSpawn: workspace.onSpawn } : {}),
            ...(workspace.signal ? { signal: workspace.signal } : {}),
            onStep: (step) => task.onStep?.(step),
            onStats: (s) => {
              Object.assign(stats, s);
              task.onStats?.(s);
            },
          });
          if (stats.sessionId) measured.limits = await readSessionRateLimits(codexHome, stats.sessionId);

          return ended;
        },
      );
    } catch (error) {
      if (error instanceof CodexLoginMissingError) throw await this.loginLostFor(task, error);
      throw new IntegrationError('unsupported', `no se pudo arrancar ${this.command}: ${(error as Error).message}`, { cause: error });
    }
    const durationMs = Math.max(0, this.now().getTime() - started);

    if (outcome.kind === 'succeeded') await loginBack('codex', this.account, this.now());
    // After its login came back, which this measurement would otherwise
    // hide; before a limit, which keeps its windows.
    if (measured.limits) await recordCodexUsage(this.account, measured.limits, 'codex-run', { now: this.now() });
    if (outcome.kind === 'limit') {
      const reset = await recordCodexLimit(this.account, outcome.resetAt, this.now());
      throw new IntegrationError('quota_exhausted', `la cuenta de Codex ${this.account} se quedó sin cuota`, { resetAt: new Date(reset.resetAt) });
    }
    if (outcome.kind === 'login') throw await this.loginLostFor(task);
    // A gateway that turned the key down for its limit (#1302): it gives no reset, so half an hour.
    if (outcome.kind === 'failed' && gateway && GATEWAY_LIMIT_PATTERN.test(outcome.message)) {
      const reset = await recordCodexLimit(this.account, new Date(this.now().getTime() + GATEWAY_RETRY_MS).toISOString(), this.now());
      throw new IntegrationError('quota_exhausted', `el gateway de ${this.account} no acepta más llamadas: ${outcome.message}`, {
        resetAt: new Date(reset.resetAt),
      });
    }

    return {
      status: outcome.kind,
      output: outcome.output,
      ...(outcome.kind === 'succeeded' ? {} : { error: outcome.message }),
      transcriptRef: stats.sessionId ?? null,
      durationMs,
    };
  }

  async quota(): Promise<QuotaView | null> {
    const quota = await quotaFor(codexQuotaKey(this.account), this.now());
    if (quota.state === 'exhausted') return { exhausted: true, used: 1, resetAt: quota.resetAt ? new Date(quota.resetAt) : null };

    return { exhausted: false, used: null, resetAt: null };
  }

  // model/list of an app-server with the account's login (#1019), in a
  // CODEX_HOME made for it, as a run's: no turn, so no quota.
  async models(): Promise<AgentModel[]> {
    // A gateway's (#1302): what it lists, by HTTP.
    const gateway = await agentGatewayOf('codex', this.account);
    if (gateway) {
      try {
        return await agentGatewayModels('codex', gateway);
      } catch (error) {
        throw new IntegrationError('unsupported', `no se pudieron leer los modelos de ${this.account}: ${(error as Error).message}`, { cause: error });
      }
    }

    try {
      return await withAccountAppServer(
        {
          command: this.command,
          account: this.account,
          codexHome: this.codexHome,
          cwd: accountHome(this.codexHome),
          baseEnv: this.baseEnv,
          sealed: this.capabilities.sealed,
        },
        listCodexModels,
      );
    } catch (error) {
      if (error instanceof CodexLoginMissingError) throw new IntegrationError('unauthorized', error.message, { cause: error });
      throw new IntegrationError('unsupported', `no se pudieron leer los modelos de ${this.account}: ${(error as Error).message}`, { cause: error });
    }
  }

  live(opts: LiveAgentOptions): LiveAgent {
    return new LiveCodex({
      ...opts,
      resolveModel: async () => codexModel(opts.model, await this.sizes(), Boolean(await agentGatewayOf('codex', this.account))),
      command: this.command,
      account: this.account,
      codexHome: this.codexHome,
      onLoginLost: () => void this.loginLost(),
    });
  }

  // What each of ronin's sizes runs with on this account, read once (#1048).
  // A list that can't be read leaves codex's default.
  private sizes(): Promise<Partial<Record<ModelSize, string>>> {
    this.sized ??= this.listed()
      .catch(() => [])
      .then((listed) => codexSizes(listed, this.modelMap));

    return this.sized;
  }

  async sessionKept(id: string, dir: string): Promise<boolean> {
    for (const home of [dir, accountHome(this.codexHome)]) if (await hasSession(join(home, 'sessions'), id)) return true;

    return false;
  }

  // How this account signs in again (agent-login.ts), where it keeps its login.
  loginHint(): string {
    const home = accountHome(this.codexHome);
    return `Vuelve a iniciar sesión en Ajustes, en la página de Codex de su workspace, o con \`codex login --device-auth\` y CODEX_HOME=${home}: con Docker, \`docker compose exec -e CODEX_HOME=${home} ronin codex login --device-auth\`; en modo personal, \`scripts/local.sh codex-login ${this.account}\`.`;
  }

  // A run's lost login waits on the account; a call aside's only fails (#994).
  private async loginLostFor(task: AgentTask, cause?: unknown) {
    if (task.aside) return asideLoginError('codex', this.account, cause);

    return loginLostError('codex', this.account, await this.loginLost(), cause);
  }

  private loginLost() {
    return recordLoginLost('codex', this.account, this.loginHint(), this.now());
  }

  private async requireQuota(): Promise<void> {
    const quota = await quotaFor(codexQuotaKey(this.account), this.now());
    if (quota.state !== 'exhausted') return;
    if (quota.reason === 'login') throw loginLostError('codex', this.account, { resetAt: quota.resetAt!, hint: this.loginHint() });

    throw new IntegrationError('quota_exhausted', `la cuenta de Codex ${this.account} no tiene cuota`, {
      resetAt: quota.resetAt ? new Date(quota.resetAt) : null,
    });
  }
}
