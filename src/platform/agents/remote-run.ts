import { config } from '../config/config.js';
import type { ActionsServer } from '../actions/server.js';
import { mintReadToken } from '@platform/integrations/github/read-token.js';
import { runnerGithubToken } from '@platform/integrations/github/runner-token.js';
import { host } from '../host/host.js';
import type { AgentRemote, AgentStats, AgentStep, AgentTask } from '../integrations/contract/agent.js';
import { log } from '../logger.js';
import { CHECKOUT_MARK, MAX_FILES_BYTES, OUTPUT_MARK, TOOLS_MARK, type RemoteTools, type RemoteWork, type RunFile } from '../runners/protocol.js';
import { runOnRunner } from '../runners/remote.js';
import { filesIn, writeFiles } from '../runners/files.js';
import { packSession, unpackSession } from '../runners/session.js';
import { applyTree, packTree } from '../runners/tree.js';
import { keptConfigDir } from '../claude/run-config.js';
import { asAgent, type AgentUser } from './agent-user.js';
import { setupTimeoutMs } from './agent-setup/build.js';
import { remoteSetup, type AgentTools } from './agent-setup/setup.js';
import type { PreparedTask } from './agent-task-types.js';
import { repoAccount, repoAgent } from './repo-agent.js';
import { activeRepo } from './repo-context.js';

// A run on one of its workspace's runners (#1340): one that reads the repo
// at a commit GitHub has and leaves its result in files, or one with
// actions, from the state of its checkout. That one is still made here, for
// when it has to run here after all; with actions, it's also where ronin
// checks what the run did, as if the agent had worked in it: each action
// brings the state of the checkout there (runners/tree.ts). So a branch's
// workshop stays here, with its session, whichever machine each run goes to.

export interface RemoteContext {
  record: { runId: string; step(step: AgentStep): void };
  label: string;
  dir: string;
  as: AgentUser | null;
  signal: AbortSignal;
  tools: AgentTools | null;
  server: ActionsServer | null;
}

export async function remoteFor(prepared: PreparedTask, ctx: RemoteContext): Promise<AgentRemote | undefined> {
  if (!config.remoteRuns || !prepared.remote || repoAccount().kind !== 'claude') return undefined;
  if (prepared.mcpConfigFile || prepared.app) return undefined;

  const { sealed, conversation, checkout } = prepared;
  const acts = prepared.actions !== undefined && ctx.server !== null;
  if (!acts && (!sealed || prepared.actions || conversation)) return undefined;

  const untrusted = checkout.kind === 'untrusted-pr-head';
  const sha = acts ? await sharedCommit(ctx) : untrusted ? checkout.sha : await cleanHead(ctx);
  if (!sha) return undefined;

  // Its paths there are others.
  const paths: Array<[string, string]> = [[ctx.dir, CHECKOUT_MARK]];
  if (sealed) paths.unshift([sealed.outputDir, OUTPUT_MARK]);
  if (ctx.tools?.status === 'ready') paths.unshift([ctx.tools.dir, TOOLS_MARK]);
  const moved = (text: string) => paths.reduce((said, [path, mark]) => said.replaceAll(path, mark), text);
  const repo = activeRepo().productRepo;
  const strip = untrusted ? [...repoAgent().projectFiles] : [];

  return async ({ session, ...launch }, onEvent) => {
    let files: RunFile[];
    let more: { tools?: RemoteTools; work?: RemoteWork };
    let prompt = moved(launch.prompt);
    try {
      files = sealed ? await filesIn(sealed.outputDir, MAX_FILES_BYTES) : [];
      more = acts ? await workOf(prepared, ctx, sha, session) : {};
      if (acts && !(await agentReadsGithub(repo))) {
        if (!prepared.withoutGithub) throw new Error('necesita leer GitHub, y con un token personal el agente de un runner no puede');

        prompt += `\n\n${await prepared.withoutGithub()}`;
      }
    } catch (error) {
      log.info(`[${ctx.label}] corre en el nodo central: ${(error as Error).message}`);

      return null;
    }

    // The session it ends with, only once it's here.
    let stats: AgentStats = {};
    let brought = false;
    const end = await runOnRunner(
      {
        ...launch,
        prompt,
        ...(launch.subagents ? { subagents: moved(launch.subagents) } : {}),
        runId: ctx.record.runId,
        label: ctx.label,
        repo,
        cloneUrl: `${config.githubWebUrl}/${repo}.git`,
        sha,
        strip,
        files,
        ...more,
      },
      {
        event: (event) => {
          if (!acts || event.type !== 'stats') return onEvent(event);

          stats = { ...stats, ...event.stats, sessionId: undefined };
          return onEvent({ type: 'stats', stats });
        },
        say: (step) => ctx.record.step(step),
        ...(acts
          ? {
              restart: async () => {
                if (brought) await applyTree(ctx.dir, more.work!.start, ctx.as);
                brought = false;
              },
              call: async ({ name, input, tree }) => {
                brought = true;
                await applyTree(ctx.dir, tree, ctx.as);

                return ctx.server!.call(name, input);
              },
            }
          : {}),
      },
      ctx.signal,
    );
    if (!end) return null;

    if (sealed) await writeFiles(sealed.outputDir, end.files);
    // What it left unpushed, for whoever goes on with it.
    if (acts && end.tree) await applyTree(ctx.dir, end.tree, ctx.as);
    if (session && end.session && more.work?.keepSession) {
      if (await keepSession(session.dir, end.session, ctx)) await onEvent({ type: 'stats', stats: { ...stats, sessionId: end.session.id } });
    }

    return end.outcome;
  };
}

async function agentReadsGithub(repo: string): Promise<boolean> {
  return (await mintReadToken(repo)) !== null || (await runnerGithubToken(repo)).agent !== null;
}

async function workOf(
  prepared: PreparedTask,
  ctx: RemoteContext,
  sha: string,
  session: AgentTask['session'],
): Promise<{ tools?: RemoteTools; work: RemoteWork }> {
  const repo = activeRepo();
  const git = async (cwd: string, args: string[], as: AgentUser | null = null) =>
    (await host().exec('git', args, as ? asAgent(as, { cwd }) : { cwd })).stdout.trim();
  const own = (key: string) => git(ctx.dir, ['config', key], ctx.as).catch(() => '');
  const [name, email] = [await own('user.name'), await own('user.email')];
  const baseSha = await git(repo.productRepoPath, ['rev-parse', `${repo.worktreeBaseRef ?? config.worktreeBaseRef}^{commit}`]);
  const ready = ctx.tools?.status === 'ready' ? await remoteSetup() : null;
  // One that can't travel isn't resumed anywhere but here.
  if (session?.resume && ctx.as) await keptConfigDir(session.dir, ctx.as);
  const data = session?.resume ? await packSession(session.dir, ctx.dir, session.resume, ctx.as) : null;
  if (session?.resume && !data) throw new Error('la sesión del agente no puede ir a otra máquina');

  return {
    ...(ready ? { tools: { ...ready, baseSha, timeoutMs: setupTimeoutMs(ready.setup) } } : {}),
    work: {
      start: await packTree(ctx.dir, sha, ctx.as),
      ...(data ? { session: { id: session!.resume!, data, fork: session!.fork === true } } : {}),
      keepSession: session !== undefined && !session.fork,
      author: name && email ? { name, email } : null,
      actions: ctx.server!.actions(),
      services: { baseSha, manifest: repo.appManifest?.text ?? null },
    },
  };
}

// Best effort: without it, the next run on the branch starts another.
async function keepSession(dir: string, { id, data }: { id: string; data: string }, { dir: cwd, as, label }: RemoteContext): Promise<boolean> {
  try {
    if (as) await keptConfigDir(dir, as);

    return await unpackSession(dir, cwd, id, data, as);
  } catch (error) {
    log.error(`[${label}] no se pudo guardar la sesión del agente`, error);

    return false;
  }
}

// The last commit of the checkout that the base branch has, and so GitHub:
// the rest travels with the run.
async function sharedCommit({ dir, as, label }: RemoteContext): Promise<string | null> {
  const repo = activeRepo();
  const git = async (cwd: string, args: string[], user: AgentUser | null) =>
    (await host().exec('git', args, user ? asAgent(user, { cwd }) : { cwd })).stdout.trim();
  try {
    const base = await git(repo.productRepoPath, ['rev-parse', `${repo.worktreeBaseRef ?? config.worktreeBaseRef}^{commit}`], null);

    return await git(dir, ['merge-base', 'HEAD', base], as);
  } catch (error) {
    log.info(`[${label}] corre en el nodo central: no comparte un commit con la rama base (${(error as Error).message.split('\n')[0]})`);

    return null;
  }
}

// The checkout's commit, when what it has is that commit and nothing else.
async function cleanHead({ dir, as, label }: RemoteContext): Promise<string | null> {
  const git = async (args: string[]) => (await host().exec('git', args, as ? asAgent(as, { cwd: dir }) : { cwd: dir })).stdout.trim();
  try {
    const changed = await git(['status', '--porcelain', '--untracked-files=no']);

    return changed ? null : await git(['rev-parse', 'HEAD']);
  } catch (error) {
    log.info(`[${label}] corre en el nodo central: no se pudo leer el commit de ${dir} (${(error as Error).message.split('\n')[0]})`);

    return null;
  }
}
