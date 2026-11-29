// A spec's conversation's own process (#772), for as long as the team is
// talking: the agent (platform's LiveClaude, the same one a live edit
// session uses) in a checkout of the spec's branch, of a user of its own.
// worker.ts starts it as an app's process, so the runner's drain doesn't
// wait for it.
//
// It answers the team's messages as the API queues them: the bus says one
// arrived (and a slow poll covers a notice it missed). After an hour without
// a message, or when the runner goes, it ends and the session is idle: its
// checkout and the agent's session stay, and the next message starts a new
// process that resumes it (--resume). Stopping the spec closes it.
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { config, agentEffortFor, agentModelFor } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import { eventHub } from '@platform/events/bus.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { repoAccount } from '@platform/agents/repo-agent.js';
import { agentUsersOn, asAgent, checkoutLease, type AgentUser } from '@platform/agents/agent-user.js';
import { LiveClaude } from '@platform/agents/live-claude.js';
import { PLUGIN_DIR, workspaceInstructions } from '@platform/agents/agent-task.js';
import { leasedCloneAt } from '@platform/git/worktree.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { quotaWait, resumeText } from '@platform/quotas/gate.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { issueResource, unlockResource, waitLockResource } from '@platform/locks/locks.js';
import { repoVocabularies } from '../items/vocabulary.js';
import { changedPaths, headSha, pendingFiles, restore, snapshot, type LiveCheckout } from '../live-edit/checkout.js';
import { SpecConversation, type SpecOps } from './conversation.js';
import { issueTextOf } from './issue.js';
import { getSession, SPEC_EVENT, updateSession, type SpecFile, type SpecSession } from './store.js';
import { introOf, readerPrompt } from './turn.js';
import { checkoutDirFor, homeDirFor, SPEC_TOOLS } from './paths.js';
import { publish, remoteHead, startRef, takeRemote } from './branch.js';
import { openSpecPr } from './pr.js';
import { announce } from './milestones.js';
import { readOnce } from './reader.js';
import { cleanUp } from './cleanup.js';
import { createPrototype, listPrototypes, PROTOTYPE_WORKER, PrototypeBusy, takeUntold } from './prototypes.js';
import type { SpecPrototypeRequest } from './prototype-worker.js';
import { launchWorker } from '@platform/workers/worker-launch.js';

export interface SpecDaemonRequest {
  repo: string;
  session: string;
}

const request = workerRequest<SpecDaemonRequest>();

// Without a message, either side's, for this long, the process ends; the
// next message starts another that resumes the agent's session.
export const IDLE_MS = 60 * 60_000;
const IDLE_CHECK_MS = 30_000;
// In case the bus missed a notice.
const POLL_MS = 15_000;
// A Markdown file of the draft goes whole to Archivos up to this size.
const MAX_CONTENT_CHARS = 200_000;

async function main(): Promise<void> {
  const db = getDb();
  if (!db) throw new Error('la conversación de un spec necesita la base de datos de ronin');
  const row = await getSession(db, request.session);
  if (!row || row.status !== 'starting') throw new Error(`el spec ${request.session} no está por arrancar`);

  const fail = async (why: string) => {
    log.error(`spec ${row.issueKey}: ${why}`);
    await updateSession(db, row.id, { status: 'closed', outcome: 'failed', error: why, pid: null });
  };

  await withProductRepo(request.repo, async () => {
    let checkout: LiveCheckout;
    let base: string;
    try {
      ({ checkout, base } = await readyCheckout(db, row));
    } catch (error) {
      await fail(`no se pudo preparar el checkout: ${(error as Error).message.split('\n')[0]}`);
      return;
    }

    const home = homeDirFor(row.id);
    // Root's, and only crossed by the rest (711): its user reaches its own directories in it.
    await mkdir(home, { recursive: true, mode: 0o711 });
    const { account, claudeConfigDir } = repoAccount();
    const agent = new LiveClaude({
      command: config.claudeCommand,
      cwd: checkout.dir,
      user: checkout.user,
      account,
      claudeConfigDir,
      model: agentModelFor('write-spec') || undefined,
      effort: agentEffortFor('write-spec') || undefined,
      pluginDir: PLUGIN_DIR,
      label: `spec ${row.issueKey}`,
      tools: SPEC_TOOLS,
      textSteps: true,
      configDir: join(home, 'claude'),
      ...(row.agentSession ? { resume: row.agentSession } : {}),
    });
    try {
      await agent.start();
    } catch (error) {
      // Its checkout and messages stay: the next message tries again.
      log.error(`spec ${row.issueKey}: el agente no arrancó`, error);
      await updateSession(db, row.id, { status: 'idle', pid: null, error: `el agente no arrancó: ${(error as Error).message.split('\n')[0]}` });
      return;
    }

    const reader = (prompt: string) =>
      readOnce(
        { command: config.claudeCommand, cwd: checkout.dir, user: checkout.user, account, claudeConfigDir, label: `spec ${row.issueKey} (lectura)` },
        prompt,
      );
    const conversation = new SpecConversation({
      db,
      session: row,
      agent,
      change: await changeWord(db, request.repo),
      ops: opsOf(db, checkout, base, row, home, reader),
      intro: () => introFor(db, row),
      quotaWait: async () => {
        const waiting = await quotaWait();
        return waiting ? resumeText(waiting.resetAt) : null;
      },
    });
    await conversation.recover();
    await updateSession(db, row.id, { status: 'open', pid: process.pid, error: null });
    log.info(`spec ${row.issueKey}: su proceso arrancó${row.agentSession ? ', retoma la conversación' : ''}`);

    const outcome = await serve(db, row, conversation, agent);
    await agent.stop().catch(() => {});
    // Closed (stopped, merged): its checkout and the rest go. Otherwise it
    // waits for the next message, without a process.
    const now = await getSession(db, row.id);
    if (!now || now.status === 'closed') await cleanUp(row.id);
    else await updateSession(db, row.id, { status: 'idle', pid: null });
    log.info(`spec ${row.issueKey}: su proceso terminó (${outcome})`);
  });
}

// Turns, one after another, until it's closed, idle for an hour, the agent
// goes, or the process is told to stop.
async function serve(db: Db, row: SpecSession, conversation: SpecConversation, agent: LiveClaude): Promise<string> {
  let wake: () => void = () => {};
  let ending: string | null = null;
  const end = (why: string) => {
    ending ??= why;
    // An answer under way is cut: stopped, or the process is going.
    if (agent.busy && (why === 'closed' || why === 'signal')) {
      conversation.abandon(why === 'closed' ? 'stopped' : 'cut');
      void agent.stop().catch(() => {});
    }
    wake();
  };
  // Stopped from the dashboard while it answers: the bus says so.
  const checkClosed = () =>
    void getSession(db, row.id)
      .then((now) => {
        if (!now || now.status === 'closed') end('closed');
      })
      .catch(() => {});

  const unsubscribe = eventHub()?.subscribe((event) => {
    if (event.type !== SPEC_EVENT || event.session !== row.id) return;
    if (agent.busy) checkClosed();
    wake();
  });
  const poll = setInterval(() => {
    if (agent.busy) checkClosed();
    wake();
  }, POLL_MS);
  const idle = setInterval(() => {
    if (!agent.busy && Date.now() - conversation.activeAt > IDLE_MS) end('idle');
  }, IDLE_CHECK_MS);
  agent.onExit((why) => end(`el agente terminó: ${why}`));
  process.once('SIGTERM', () => end('signal'));
  process.once('SIGINT', () => end('signal'));

  try {
    while (!ending) {
      const now = await getSession(db, row.id);
      if (!now || now.status === 'closed') return 'closed';

      const outcome = await conversation.turn();
      if (outcome === 'quota') return 'quota';
      if (outcome !== 'nothing') continue;

      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }

    return ending;
  } finally {
    unsubscribe?.();
    clearInterval(poll);
    clearInterval(idle);
  }
}

// The spec's branch, in a clone of a user of its own that lives as long as
// the session: made the first time, the same one after (a restart keeps
// it, with its lease). Where it starts: startRef.
async function readyCheckout(db: Db, row: SpecSession): Promise<{ checkout: LiveCheckout; base: string }> {
  const dir = checkoutDirFor(row.id);
  const repo = activeRepo().productRepoPath;
  if (row.checkout && (await host().fs.exists(join(dir, '.git')))) {
    const user = await checkoutLease(dir);
    if (!user && agentUsersOn()) throw new Error('el checkout del spec ya no tiene su usuario');
    const checkout = { dir, repo, user };

    return { checkout, base: row.baseSha ?? (await headSha(checkout)) };
  }

  await host().exec('git', ['fetch', '--quiet', 'origin'], { cwd: repo });
  const onOrigin = await host()
    .exec('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${row.branch}`], { cwd: repo })
    .then(
      () => true,
      () => false,
    );
  const ref = startRef({ branch: row.branch, onOrigin, published: row.headSha !== null, baseRef: activeRepo().worktreeBaseRef ?? config.worktreeBaseRef });
  await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
  // Without agents' users (a runner installed by hand), a worktree of ronin's own.
  let user: AgentUser | null = null;
  if (agentUsersOn()) user = await leasedCloneAt(dir, ref, `spec ${row.issueKey}`);
  else await host().exec('git', ['worktree', 'add', '--detach', dir, ref], { cwd: repo });
  const checkout = { dir, repo, user };
  await git(checkout, ['checkout', '--quiet', '-B', row.branch]);
  const base = await headSha(checkout);
  await updateSession(db, row.id, { checkout: dir, baseSha: base });

  return { checkout, base };
}

async function git(c: LiveCheckout, args: string[]): Promise<string> {
  const opts = { cwd: c.dir };

  return (await host().exec('git', args, c.user ? asAgent(c.user, opts) : opts)).stdout;
}

function opsOf(db: Db, checkout: LiveCheckout, base: string, row: SpecSession, home: string, reader: (prompt: string) => Promise<string>): SpecOps {
  const lock = issueResource(row.issue);

  return {
    read: (file) => readFile(join(checkout.dir, row.specDir, file), 'utf8').catch(() => ''),
    // revise-spec (Ajustar) holds the issue while it writes to the branch: a turn waits for it, and it for the turn.
    exclusive: async (fn) => {
      await waitLockResource(lock);
      try {
        return await fn();
      } finally {
        await unlockResource(lock);
      }
    },
    sync: async () => {
      const remote = await remoteHead(checkout, row.branch);
      if (remote) await takeRemote(checkout, remote);
    },
    publish: async (message, expected) =>
      publish(checkout, { branch: row.branch, folder: row.specDir, message, expected: expected ?? (await remoteHead(checkout, row.branch)), base }),
    review: (earlier) => reader(readerPrompt(row.specDir, earlier)),
    prototype: async ({ instruction, by }) => {
      if (!row.appName) return { noApp: true as const };
      try {
        const made = await createPrototype(db, row, { instruction, requestedBy: by });
        launchWorker(PROTOTYPE_WORKER, { repo: row.repo, session: row.id, n: made.n } satisfies SpecPrototypeRequest);

        return { n: made.n };
      } catch (error) {
        if (error instanceof PrototypeBusy) return { busy: error.n };
        throw error;
      }
    },
    untold: () => takeUntold(db, row.id),
    lastPrototype: async () => (await listPrototypes(db, row.id)).filter((p) => p.status === 'done').at(-1) ?? null,
    openPr: async (input) => openSpecPr(db, (await getSession(db, row.id)) ?? row, input),
    announce: async (pr) => announce(db, (await getSession(db, row.id)) ?? row, { kind: 'pr', ...pr }),
    snapshot: () => snapshot(checkout),
    changedPaths: (from, to) => changedPaths(checkout, from, to),
    restore: (tree, paths) => restore(checkout, tree, paths),
    draft: async (tree, changedIn) => {
      const inFolder = (await changedPaths(checkout, base, tree)).filter((p) => p.startsWith(`${row.specDir}/`));
      const touched = new Map(inFolder.map((p) => [p, changedIn.has(p) ? [changedIn.get(p)!] : []]));
      const files = await pendingFiles(checkout, base, tree, touched);

      const withContent = async (f: Omit<SpecFile, 'changedIn' | 'content'>): Promise<Pick<SpecFile, 'content'>> => {
        if (f.status === 'removed' || !/\.(md|markdown)$/i.test(f.path)) return {};
        const text = await readFile(join(checkout.dir, f.path), 'utf8').catch(() => null);

        return text !== null && text.length <= MAX_CONTENT_CHARS ? { content: text } : {};
      };

      return Promise.all(files.map(async ({ requests, ...f }): Promise<SpecFile> => ({ ...f, changedIn: requests[0] ?? null, ...(await withContent(f)) })));
    },
    hand: (messages) => handAttachments(home, checkout.user, messages),
  };
}

// The attachments, copied where the agent's user reads them: its session's
// home, next to its Claude config, outside the checkout.
async function handAttachments(home: string, user: AgentUser | null, messages: Array<{ attachments: Array<{ path: string }> }>): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const all = messages.flatMap((m) => m.attachments);
  if (!all.length) return files;

  const dir = join(home, 'attachments');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const a of all) {
    const to = join(dir, basename(a.path));
    await copyFile(a.path, to);
    files.set(a.path, to);
  }
  if (user) await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, dir]);

  return files;
}

async function introFor(db: Db, row: SpecSession): Promise<string> {
  const [issue, instructions] = await Promise.all([issueTextOf(db, row), workspaceInstructions('write-spec')]);
  const base = (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');

  return introOf({ repo: request.repo, issue, appName: row.appName, specDir: row.specDir, branch: row.branch, base, instructions: instructions.line });
}

runWorker(`spec ${request.session}`, main);

// What the repo's code integration calls a change, for the conversation (#611).
async function changeWord(db: Db, repo: string): Promise<{ one: string }> {
  const words = await repoVocabularies(db, [repo]).catch(() => null);

  return { one: words?.[repo]?.change?.one ?? 'pull request' };
}
