import { config } from '../config/config.js';
import { host } from '../host/host.js';
import type { AgentRemote, AgentStep } from '../integrations/contract/agent.js';
import { log } from '../logger.js';
import { CHECKOUT_MARK, MAX_FILES_BYTES, OUTPUT_MARK, type RunFile } from '../runners/protocol.js';
import { runOnRunner } from '../runners/remote.js';
import { filesIn, writeFiles } from '../runners/files.js';
import { asAgent, type AgentUser } from './agent-user.js';
import type { PreparedTask } from './agent-task-types.js';
import { repoAccount, repoAgent } from './repo-agent.js';
import { activeRepo } from './repo-context.js';

// A run on one of its workspace's runners (#1340): only one that reads the
// repo at a commit GitHub has and leaves its result in files. Its checkout
// is still made here, for when it has to run here after all.

export interface RemoteContext {
  record: { runId: string; step(step: AgentStep): void };
  label: string;
  dir: string;
  as: AgentUser | null;
  signal: AbortSignal;
}

export async function remoteFor(prepared: PreparedTask, ctx: RemoteContext): Promise<AgentRemote | undefined> {
  const { sealed, checkout } = prepared;
  if (!config.remoteRuns || !prepared.remote || !sealed) return undefined;
  if (prepared.actions || prepared.mcpConfigFile || prepared.conversation || prepared.app) return undefined;
  if (repoAccount().kind !== 'claude') return undefined;

  const untrusted = checkout.kind === 'untrusted-pr-head';
  const sha = untrusted ? checkout.sha : await cleanHead(ctx);
  if (!sha) return undefined;

  // Its paths there are others.
  const moved = (text: string) => text.replaceAll(sealed.outputDir, OUTPUT_MARK).replaceAll(ctx.dir, CHECKOUT_MARK);
  const repo = activeRepo().productRepo;
  const strip = untrusted ? [...repoAgent().projectFiles] : [];

  return async (launch, onEvent) => {
    let files: RunFile[];
    try {
      files = await filesIn(sealed.outputDir, MAX_FILES_BYTES);
    } catch (error) {
      log.info(`[${ctx.label}] corre en el nodo central: ${(error as Error).message}`);

      return null;
    }

    const end = await runOnRunner(
      {
        ...launch,
        prompt: moved(launch.prompt),
        ...(launch.subagents ? { subagents: moved(launch.subagents) } : {}),
        runId: ctx.record.runId,
        label: ctx.label,
        repo,
        cloneUrl: `${config.githubWebUrl}/${repo}.git`,
        sha,
        strip,
        files,
      },
      { event: onEvent, say: (step) => ctx.record.step(step) },
      ctx.signal,
    );
    if (end) await writeFiles(sealed.outputDir, end.files);

    return end?.outcome ?? null;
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
