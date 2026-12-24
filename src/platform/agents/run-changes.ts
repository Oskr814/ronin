import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { getDb } from '../db/db.js';
import { filesBetween } from '../git/live-checkout.js';
import { remoteBranchOf } from '../git/ronin-branch.js';
import { host } from '../host/host.js';
import { log, redact } from '../logger.js';
import type { PreparedTask } from './agent-task-types.js';
import { asAgent, type AgentUser } from './agent-user.js';
import { dropRunChanges, putRunChanges, sameRunChanges, type RunChanges, type RunFile } from './run-changes-store.js';

// What a run that writes code has changed so far (#1345), for the
// dashboard's Archivos: its commits that aren't on the repository yet and
// what it has without a commit. The run's own process looks at its checkout
// every few seconds, as the checkout's user, and leaves it in the database.
// It never touches the agent's index, and what git ignores never shows.

const LOOK_MS = 3_000;
// On a big repository a look takes longer: it rests as many times as that.
const REST = 4;
const GIT_TIMEOUT_MS = 60_000;
// Past this much, a file goes without its diff.
const MAX_TOTAL_CHARS = 2_000_000;

export interface RunCheckoutAt {
  dir: string;
  // The repo's shared clone, which knows what was pushed.
  repoPath: string;
  branch: string;
  user: AgentUser | null;
  // `commits`: only what's committed, for a run that reads (the internal
  // review), whose checkout ronin leaves without the agent's own files.
  shows: 'all' | 'commits';
}

// What a run shows while it goes: one that may push shows all it has, and
// the review of a change ronin hasn't published, its commits. The rest, nothing.
export function showsOf({ actions, checkout }: Pick<PreparedTask, 'actions' | 'checkout'>): RunCheckoutAt['shows'] | null {
  if (actions?.allowed.includes('git.push')) return 'all';

  return checkout.kind === 'untrusted-pr-head' && checkout.staged ? 'commits' : null;
}

// Looks at one checkout, time after time: it remembers what the changes are
// counted from, and what it said last.
export function changesReader(at: RunCheckoutAt) {
  const git = async (args: string[], env: Record<string, string> = {}) => {
    const opts = { cwd: at.dir, maxBuffer: 64 * 1024 * 1024, timeout: GIT_TIMEOUT_MS };

    return (await host().exec('git', args, at.user ? asAgent(at.user, { ...opts, env }) : { ...opts, env: { ...process.env, ...env } })).stdout;
  };
  const holds = (args: string[]) =>
    git(args).then(
      () => true,
      () => false,
    );
  let base: string | null = null;
  // The branch's commit on the repository, when it's there from before the run.
  let sent: string | null = null;
  let index: string | null = null;
  let last: string | null = null;

  const pushed = async () => {
    const ref = `refs/remotes/origin/${remoteBranchOf(at.branch)}`;

    return (await host().exec('git', ['for-each-ref', '--format=%(objectname)', ref], { cwd: at.repoPath })).stdout.trim() || null;
  };

  // The branch as the repository has it; one that isn't there yet, the
  // commit it was made from.
  const baseOf = async (): Promise<string> => {
    if (base && !sent) return base;

    const now = await pushed();
    if (!base) {
      if (now && (await holds(['cat-file', '-e', `${now}^{commit}`]))) return (base = sent = now);

      const first = (await git(['rev-list', '--topo-order', '--reverse', 'HEAD', '--not', '--remotes=origin'])).split('\n')[0];

      return (base = (await git(['rev-parse', first ? `${first}^` : 'HEAD'])).trim());
    }
    // The run pushed: what it pushed is on the repository already.
    if (now && now !== sent && (await holds(['merge-base', '--is-ancestor', now, 'HEAD']))) base = sent = now;

    return base;
  };

  const close = async (): Promise<void> => {
    if (!index) return;

    const rm = ['-f', '--', index, `${index}.lock`];
    await host().exec('rm', rm, at.user ? asAgent(at.user, { cwd: at.dir }) : { cwd: at.dir });
  };

  // The tree of what the checkout has, through an index of its own that
  // stays between looks: git only reads again the files that changed.
  const treeNow = async (): Promise<string> => {
    if (at.shows === 'commits') return (await git(['rev-parse', 'HEAD^{tree}'])).trim();

    if (!index) {
      index = join((await git(['rev-parse', '--absolute-git-dir'])).trim(), 'ronin-run-index');
      // One that a run cut halfway left in its workshop.
      await close();
    }
    const env = { GIT_INDEX_FILE: index };
    await git(['read-tree', '--reset', 'HEAD'], env);
    await git(['add', '-A'], env);

    return (await git(['write-tree'], env)).trim();
  };

  return {
    // What it has now, or null if it's what it had.
    async look(): Promise<RunChanges | null> {
      const from = await baseOf();
      const [tree, head] = [await treeNow(), (await git(['rev-parse', 'HEAD'])).trim()];
      const version = createHash('sha256').update(`${from} ${head} ${tree}`).digest('hex').slice(0, 16);
      if (version === last) return null;

      const loose = new Set((await git(['diff', '--name-only', '--no-renames', '-z', 'HEAD', tree])).split('\0').filter(Boolean));
      const files = (await filesBetween(at, from, tree)).map((f) => ({ ...f, loose: loose.has(f.path) }));
      const commits = Number(await git(['rev-list', '--count', `${from}..HEAD`]));
      last = version;

      return { version, commits, files: shown(files) };
    },
    close,
  };
}

// As they're kept: without ronin's secrets, as the log, nor what Postgres
// can't store, and up to a size.
function shown(files: RunFile[]): RunFile[] {
  let total = 0;

  return files.map((f) => {
    total += f.patch.length;

    return { ...f, patch: total > MAX_TOTAL_CHARS ? '' : redact(f.patch).replaceAll('\0', '\ufffd') };
  });
}

export interface ChangesWatch {
  stop(): Promise<void>;
}

// Looks at a run's checkout while it goes. A look that fails never fails
// the run: the next one tries again.
export function watchChanges(runId: string, at: Omit<RunCheckoutAt, 'shows'>, shows: RunCheckoutAt['shows'] | null, { everyMs = LOOK_MS } = {}): ChangesWatch {
  if (!shows) return { stop: async () => {} };

  const reader = changesReader({ ...at, shows });
  let stopped = false;
  let said = false;
  let timer: NodeJS.Timeout | undefined;
  const look = async () => {
    const start = Date.now();
    try {
      const changes = await reader.look();
      if (stopped) return;

      await (changes ? putRunChanges(getDb(), runId, changes) : sameRunChanges(getDb(), runId));
    } catch (error) {
      if (!said) log.info(`corrida ${runId}: no se pudo ver qué lleva cambiado (${(error as Error).message.split('\n')[0]})`);
      said = true;
    }
    if (stopped) return;

    timer = setTimeout(next, Math.max(everyMs, (Date.now() - start) * REST));
    timer.unref();
  };
  let looking: Promise<void> = Promise.resolve();
  const next = () => {
    looking = look();
  };
  next();

  return {
    // Once it's back, nothing of this is left in the checkout.
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await looking;
      await Promise.all([reader.close(), Promise.resolve().then(() => dropRunChanges(getDb(), runId))]).catch((error) =>
        log.info(`corrida ${runId}: no se pudo quitar lo que se mostraba de ella (${(error as Error).message.split('\n')[0]})`),
      );
    },
  };
}
