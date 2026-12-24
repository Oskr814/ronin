import { basename, join, resolve } from 'node:path';
import { asAgent, killAll, makeUser, wipeHere, type AgentUser } from '@platform/agents/own-user.js';
import { limitResetOf, type LimitHint } from '@platform/claude/claude-usage.js';
import { host } from '@platform/host/host.js';
import { gatewayEnv } from '@platform/integrations/claude/gateway.js';
import { claudeArgs, claudeEnv, spawnClaude, type ClaudeOutcome } from '@platform/integrations/claude/process.js';
import type { Loopback } from '@platform/actions/loopback.js';
import { withToolsPath, type AgentTools } from '@platform/agents/agent-setup/build.js';
import { log } from '@platform/logger.js';
import { filesIn, writeFiles } from '@platform/runners/files.js';
import { packSession, unpackSession } from '@platform/runners/session.js';
import { packTree } from '@platform/runners/tree.js';
import { CHECKOUT_MARK, MAX_FILES_BYTES, OUTPUT_MARK, TOOLS_MARK, type RemoteEvent, type RemoteRun, type RunEnd } from '@platform/runners/protocol.js';
import { startActions, type Ask } from './actions.js';
import { checkout } from './checkout.js';
import { machineServices } from './services.js';
import { prepareTools } from './tools.js';

// One agent's run on this machine (#1340): a user of its own, a clone, its
// output directory and `claude -p`. Everything of it goes when it ends.

// Above the central node's own users of an image that has both.
const SLOT_UIDS = 5_000;

export interface RunnerHome {
  // The machine's data, where the copies of the repos are.
  dir: string;
  command: string;
  // The first uid of the agents' users; without it (not in the image) they run as this process's.
  uidBase: number | null;
}

export const runnerHome = (dir: string, env = process.env): RunnerHome => ({
  dir,
  command: env.CLAUDE_COMMAND || 'claude',
  uidBase: env.RONIN_AGENT_UID_BASE ? Number(env.RONIN_AGENT_UID_BASE) : null,
});

function userOf(home: RunnerHome, slot: number): AgentUser | null {
  if (home.uidBase === null) return null;

  const uid = home.uidBase + SLOT_UIDS + slot;
  return { name: `agent-${slot}`, uid, gid: uid, home: `/home/agent-${slot}` };
}

const unable = (error: unknown): RunEnd => ({
  outcome: {
    kind: 'unable',
    message: `${String((error as Error).message)
      .split('\n')
      .slice(0, 3)
      .join(' ')}.`,
  },
  files: [],
});

export async function runHere(
  home: RunnerHome,
  slot: number,
  run: RemoteRun,
  onEvent: (event: RemoteEvent) => void,
  ask: Ask,
  signal: AbortSignal,
): Promise<RunEnd> {
  const user = userOf(home, slot);
  const base = user?.home ?? join(home.dir, 'runs', String(slot));
  const clean = async () => {
    if (user) {
      await killAll(user.uid);
      await wipeHere(user);
    } else await host().fs.rm(base, { recursive: true, force: true });
  };

  try {
    await clean();
    return await inPlace(home, base, user, run, onEvent, ask, signal);
  } catch (error) {
    return unable(error);
  } finally {
    await clean().catch(() => {});
  }
}

async function inPlace(
  home: RunnerHome,
  base: string,
  user: AgentUser | null,
  run: RemoteRun,
  onEvent: (event: RemoteEvent) => void,
  ask: Ask,
  signal: AbortSignal,
): Promise<RunEnd> {
  const [repo, out, config, subagents] = ['repo', 'out', 'claude', 'subagents.json'].map((name) => join(base, name));
  if (user) await makeUser(user);
  await host().fs.mkdir(base, { recursive: true, mode: 0o700 });
  // Its own from the start: its git works in there, and nothing of its runs yet.
  if (user) await host().exec('chown', [`${user.uid}:${user.gid}`, base]);
  await checkout(home.dir, repo, run, run.credentials.git, user);
  // What root works on for the run, out of its user's reach.
  const root = join(home.dir, 'work', basename(base));

  const tools = await prepareTools(home.dir, `${root}-setup`, run, user, (text) => onEvent({ type: 'step', step: { kind: 'text', text } }));

  await host().fs.mkdir(out, { recursive: true });
  await host().fs.mkdir(config, { recursive: true });
  await writeFiles(out, run.files);
  const placed = (text: string) =>
    text
      .replaceAll(OUTPUT_MARK, out)
      .replaceAll(CHECKOUT_MARK, repo)
      .replaceAll(TOOLS_MARK, tools?.dir ?? '');
  if (run.subagents) await host().fs.writeFile(subagents, placed(run.subagents), { mode: 0o600 });
  if (user) await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, base]);

  const before = run.work?.session;
  const resumed = before !== undefined && (await unpackSession(config, repo, before.id, before.data, user));
  let sessionId: string | undefined;
  const heard = (event: RemoteEvent) => {
    if (event.type === 'stats' && event.stats.sessionId) sessionId = event.stats.sessionId;
    onEvent(event);
  };

  const services = run.work ? machineServices(home.dir, `${root}-services`, repo, run, user) : null;
  const actions = services ? await startActions(run, repo, user, services, ask) : null;
  let outcome: RunEnd['outcome'];
  try {
    outcome = await agent(home, { repo, config, subagents }, user, { ...run, prompt: placed(run.prompt) }, resumed, heard, signal, tools, actions);
    // What it left running could still change what it wrote.
    if (user) await killAll(user.uid);
  } finally {
    await actions?.close();
    await services?.close().catch((error) => log.error(`[${run.label}] no se pudieron bajar los servicios`, error));
  }
  if (outcome.kind === 'unable') return { outcome, files: [] };

  try {
    const session = run.work?.keepSession && sessionId ? await packSession(config, repo, sessionId, user) : null;

    return {
      outcome,
      files: await filesIn(out, MAX_FILES_BYTES),
      ...(run.work ? { tree: await packTree(repo, run.sha, user) } : {}),
      ...(session ? { session: { id: sessionId!, data: session } } : {}),
    };
  } catch (error) {
    return { outcome: { kind: 'failed', output: '', message: (error as Error).message }, files: [] };
  }
}

async function agent(
  home: RunnerHome,
  at: { repo: string; config: string; subagents: string },
  user: AgentUser | null,
  run: RemoteRun,
  resumed: boolean,
  onEvent: (event: RemoteEvent) => void,
  signal: AbortSignal,
  tools: AgentTools | null,
  actions: Loopback | null,
): Promise<RunEnd['outcome']> {
  const { claude, agentGithub } = run.credentials;
  const base = claudeEnv(
    process.env,
    {
      ...(user ? { HOME: asAgent(user).env!.HOME! } : {}),
      ...(agentGithub ? { GH_TOKEN: agentGithub } : {}),
      ...tools?.env,
      PATH: withToolsPath(tools, `${resolve('bin')}:${process.env.PATH ?? ''}`),
      ...(actions ? { RONIN_ACTIONS_URL: actions.url, RONIN_ACTIONS_TOKEN: actions.token } : {}),
      CLAUDE_CONFIG_DIR: at.config,
    },
    true,
  );
  const env = 'gateway' in claude ? gatewayEnv(base, claude.gateway, at.config) : { ...base, CLAUDE_CODE_OAUTH_TOKEN: claude.token };
  // No database here: what it says of the account's usage goes to the central node.
  let hint: LimitHint = {};
  const usage = {
    rateLimit: async (info: unknown) => onEvent({ type: 'rate', info }),
    limitHit: async (said: LimitHint) => {
      hint = said;
      return limitResetOf(null, said);
    },
  };

  let outcome: ClaudeOutcome;
  try {
    outcome = await spawnClaude({
      command: home.command,
      cwd: at.repo,
      args: claudeArgs(run.prompt, {
        ...(run.model ? { model: run.model } : {}),
        ...(run.effort ? { effort: run.effort } : {}),
        ...(run.subagents ? { agentsFile: at.subagents } : {}),
        ...(run.plugins ? { pluginDir: resolve('plugin') } : {}),
        noTools: run.noTools,
        ...(resumed ? { resume: run.work!.session!.id, fork: run.work!.session!.fork } : {}),
      }),
      env,
      claudeConfigDir: '',
      label: run.label,
      timeoutMs: run.timeoutMs,
      ...(user ? { runAs: user } : {}),
      ...(actions ? { onSpawn: actions.bind } : {}),
      signal,
      usage,
      sink: { step: (step) => onEvent({ type: 'step', step }), result: (stats) => onEvent({ type: 'stats', stats }) },
    });
  } catch (error) {
    return { kind: 'unable', message: `no se pudo arrancar ${home.command}: ${(error as Error).message}.` };
  }

  return outcome.kind === 'limit' ? { kind: 'limit', output: outcome.output, message: outcome.message, hint } : outcome;
}
