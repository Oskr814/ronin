import { getDb } from '../db/db.js';
import { host } from '../host/host.js';
import { log } from '../logger.js';
import { remoteBranchOf } from '../git/ronin-branch.js';
import { asAgent, type AgentUser } from './agent-user.js';
import { AgentCancelledError } from './errors.js';
import { killRunLeftovers } from './leftovers.js';
import { cancelAskedBy } from './runs-store.js';

// A run cancelled by a person while it goes (#1192). The dashboard only
// notes who asked, on the run's row; the process that runs it looks there,
// cuts its agent and ends the run as cancelled, with what it left behind.
// Its work was paused before, so nothing starts in its place.

const LOOK_MS = 2_000;
// After the agent had its time to go (stop-child.ts), whatever the run started goes too:
// one of those may hold the agent's output open, and the run would never end.
const REST_MS = 6_000;

export interface RunCancel {
  // Aborted once someone cancels it: what stops the agent (AgentWorkspace).
  signal: AbortSignal;
  // Who cancelled it, or null while nobody did.
  by(): string | null;
  stop(): void;
}

// `mark`: what the run's processes carry (AGENT_RUN_ENV).
export function watchCancel(
  runId: string,
  mark: string,
  { everyMs = LOOK_MS, restMs = REST_MS, asked = (id: string) => cancelAskedBy(getDb(), id) } = {},
): RunCancel {
  const controller = new AbortController();
  let by: string | null = null;
  let looking = false;
  let rest: NodeJS.Timeout | undefined;
  const look = async () => {
    if (looking || by) return;

    looking = true;
    try {
      by = await asked(runId);
      if (by) {
        log.info(`corrida ${runId}: ${by} la canceló`);
        clearInterval(timer);
        controller.abort();
        rest = setTimeout(() => killRunLeftovers(mark), restMs);
      }
    } catch {
      // The database, for a moment: it looks again.
    } finally {
      looking = false;
    }
  };
  const timer = setInterval(() => void look(), everyMs);
  timer.unref();

  const stop = () => {
    clearInterval(timer);
    clearTimeout(rest);
  };

  return { signal: controller.signal, by: () => by, stop };
}

// What a cancelled run leaves in its checkout that isn't on its branch:
// commits neither pushed nor staged by ronin, and files with changes.
export interface LeftBehind {
  commits: number;
  files: number;
}

export async function leftBehind(dir: string, repoPath: string, branch: string, as: AgentUser | null): Promise<LeftBehind | null> {
  const inCheckout = async (args: string[]) => (await host().exec('git', args, as ? asAgent(as, { cwd: dir }) : { cwd: dir })).stdout.trim();
  const lines = (text: string) => text.split('\n').filter(Boolean);
  try {
    // What ronin has of it: pushed since the run began, or staged for its review (#1220).
    const refs = [`refs/remotes/origin/${remoteBranchOf(branch)}`, `refs/ronin/staged/${branch}`];
    const kept = lines((await host().exec('git', ['for-each-ref', '--format=%(objectname)', ...refs], { cwd: repoPath })).stdout);
    // A commit the checkout doesn't have can't be one of its own.
    const known: string[] = [];
    for (const sha of kept)
      if (
        await inCheckout(['cat-file', '-e', `${sha}^{commit}`]).then(
          () => true,
          () => false,
        )
      )
        known.push(sha);
    const [commits, files] = await Promise.all([
      inCheckout(['rev-list', '--count', 'HEAD', '--not', '--remotes=origin', ...known]),
      inCheckout(['status', '--porcelain']),
    ]);

    return { commits: Number(commits), files: lines(files).length };
  } catch (error) {
    log.info(`no se pudo ver qué dejó la corrida cancelada en ${dir} (${(error as Error).message.split('\n')[0]})`);

    return null;
  }
}

const some = (n: number, one: string, many: string) => (n === 0 ? [] : [n === 1 ? `1 ${one}` : `${n} ${many}`]);

// The error a cancelled run ends with: its text is what the run's page says.
export function cancelledError(by: string, left: LeftBehind | null): AgentCancelledError {
  const what = left && [...some(left.commits, 'commit', 'commits'), ...some(left.files, 'archivo con cambios', 'archivos con cambios')].join(' y ');
  const rest = left === null ? '' : what ? ` Quedó sin subir: ${what}.` : ' No quedó nada sin subir.';

  return new AgentCancelledError(`La canceló ${by}.${rest}`);
}
