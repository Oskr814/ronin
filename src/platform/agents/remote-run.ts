import { config } from '../config/config.js';
import type { ActionsServer } from '../actions/server.js';
import { mintReadToken } from '@platform/integrations/github/read-token.js';
import { runnerGithubToken } from '@platform/integrations/github/runner-token.js';
import { host } from '../host/host.js';
import type { AgentRemote, AgentStep } from '../integrations/contract/agent.js';
import { log } from '../logger.js';
import { CHECKOUT_MARK, MAX_FILES_BYTES, OUTPUT_MARK, TOOLS_MARK, type RemoteTools, type RemoteWork, type RunFile } from '../runners/protocol.js';
import { runOnRunner } from '../runners/remote.js';
import { filesIn, writeFiles } from '../runners/files.js';
import { applyTree, restoreTree } from '../runners/tree.js';
import { asAgent, type AgentUser } from './agent-user.js';
import { setupTimeoutMs } from './agent-setup/build.js';
import { remoteSetup, type AgentTools } from './agent-setup/setup.js';
import type { PreparedTask } from './agent-task-types.js';
import { repoAccount, repoAgent } from './repo-agent.js';
import { activeRepo } from './repo-context.js';

// A run on one of its workspace's runners (#1340): one that reads the repo
// at a commit GitHub has and leaves its result in files, or one that writes
// code on its own branch, from the start. Its checkout is still made here,
// for when it has to run here after all; of one that writes code, it's also
// where ronin checks what it did, as if the agent had worked in it: each
// action brings the state of the checkout there (runners/tree.ts).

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

  const { sealed, actions, conversation, checkout } = prepared;
  const writes = actions?.push?.mode === 'branch' && ctx.server !== null;
  // A conversation goes on where its session is.
  if (writes ? conversation?.resume || conversation?.interrupted : !sealed || actions || conversation) return undefined;

  const untrusted = checkout.kind === 'untrusted-pr-head';
  const sha = untrusted ? checkout.sha : await cleanHead(ctx);
  if (!sha) return undefined;

  // Its paths there are others.
  const paths: Array<[string, string]> = [[ctx.dir, CHECKOUT_MARK]];
  if (sealed) paths.unshift([sealed.outputDir, OUTPUT_MARK]);
  if (ctx.tools?.status === 'ready') paths.unshift([ctx.tools.dir, TOOLS_MARK]);
  const moved = (text: string) => paths.reduce((said, [path, mark]) => said.replaceAll(path, mark), text);
  const repo = activeRepo().productRepo;
  const strip = untrusted ? [...repoAgent().projectFiles] : [];

  return async (launch, onEvent) => {
    let files: RunFile[];
    let more: { tools?: RemoteTools; work?: RemoteWork };
    let prompt = moved(launch.prompt);
    try {
      files = sealed ? await filesIn(sealed.outputDir, MAX_FILES_BYTES) : [];
      more = writes ? await workOf(prepared, ctx) : {};
      if (writes && prepared.withoutGithub && !(await agentReadsGithub(repo))) prompt += `\n\n${await prepared.withoutGithub()}`;
    } catch (error) {
      log.info(`[${ctx.label}] corre en el nodo central: ${(error as Error).message}`);

      return null;
    }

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
          // Its session stays there: the next run on the branch starts another.
          if (writes && event.type === 'stats') return onEvent({ ...event, stats: { ...event.stats, sessionId: undefined } });

          return onEvent(event);
        },
        say: (step) => ctx.record.step(step),
        ...(writes
          ? {
              restart: async () => {
                if (brought) await restoreTree(ctx.dir, sha, prepared.branch, ctx.as);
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
    if (writes && end.tree) await applyTree(ctx.dir, end.tree, ctx.as);

    return end.outcome;
  };
}

async function agentReadsGithub(repo: string): Promise<boolean> {
  return (await mintReadToken(repo)) !== null || (await runnerGithubToken(repo)).agent !== null;
}

async function workOf(prepared: PreparedTask, ctx: RemoteContext): Promise<{ tools?: RemoteTools; work: RemoteWork }> {
  const repo = activeRepo();
  const git = async (cwd: string, args: string[], as: AgentUser | null = null) =>
    (await host().exec('git', args, as ? asAgent(as, { cwd }) : { cwd })).stdout.trim();
  const own = (key: string) => git(ctx.dir, ['config', key], ctx.as).catch(() => '');
  const [name, email] = [await own('user.name'), await own('user.email')];
  const baseSha = await git(repo.productRepoPath, ['rev-parse', `${repo.worktreeBaseRef ?? config.worktreeBaseRef}^{commit}`]);
  const ready = ctx.tools?.status === 'ready' ? await remoteSetup() : null;

  return {
    ...(ready ? { tools: { ...ready, baseSha, timeoutMs: setupTimeoutMs(ready.setup) } } : {}),
    work: {
      branch: prepared.branch,
      author: name && email ? { name, email } : null,
      actions: ctx.server!.actions(),
      services: { baseSha, manifest: repo.appManifest?.text ?? null },
    },
  };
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
