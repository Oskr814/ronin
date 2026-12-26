import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { config, agentEffortFor, agentModelFor } from '@platform/config/config.js';
import { PLUGIN_DIR } from '@platform/agents/agent-task.js';
import { agentUsersOn, asAgent, releaseCheckout, type AgentUser } from '@platform/agents/agent-user.js';
import { TurnAgent } from '@platform/agents/conversation/agent.js';
import { agentDirOf, sessionHome } from '@platform/agents/conversation/session.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { leasedCloneAt } from '@platform/git/worktree.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { quotaWait } from '@platform/quotas/gate.js';
import type { TurnResult } from '@platform/integrations/contract/agent.js';
import { appPathOf, designGuide } from '@domains/runtime/design-guide.js';
import type { Findings, PortalRequest } from '../types.js';
import { conversationOf, stageImages } from '../staged.js';
import { pageText, readReply } from './text.js';

// Who writes a request's fast prototype (#1467): an agent that only reads
// and edits files, in a checkout of the base branch of a user of its own,
// without bringing the app up. The page comes out of it; the rest of the
// checkout is thrown away. Inside withActiveRepo.

const FOLDER = '.pedido';
const FILE = `${FOLDER}/prototipo.html`;
// Bigger than this, it's not a prototype.
const MAX_HTML = 500_000;

export interface PageAsked {
  instruction: string;
  pick?: { label: string; selector?: string };
  findings?: Findings;
  // The team chose this way of doing it (#739): it's done even against the design.
  byTeam?: boolean;
}

// `html`: null, it left the page as it was. `team`: what someone of the team has to decide.
export interface PageMade {
  html: string | null;
  said: string;
  team: string[];
}

export interface PageMaker {
  make(asked: PageAsked): Promise<PageMade>;
  close(): Promise<void>;
}

export interface PageAgent {
  readonly starting?: boolean;
  ask(text: string, onStep: (line: string) => void): Promise<TurnResult>;
  stop(): Promise<void>;
}

// The page's turns, over a checkout that's ready: what the agent is told,
// and what it left. `read`: the page, null when there's none.
export function pageTurns(p: {
  agent: PageAgent;
  request: () => Promise<Pick<PortalRequest, 'app'>>;
  appPath: string | null;
  design: string | null;
  conversation: () => Promise<Array<{ from: string; text: string; images: string[] }>>;
  read: () => Promise<string | null>;
  onStep?: (line: string) => void;
  signal?: AbortSignal;
}): PageMaker['make'] {
  return async (asked) => {
    const before = await p.read();
    const text = pageText({
      file: FILE,
      changes: before !== null,
      appName: (await p.request()).app,
      appPath: p.appPath,
      design: p.design,
      // A process that starts knows nothing of what was said.
      ...(p.agent.starting === false ? {} : { conversation: await p.conversation() }),
      ...asked,
    });
    // Stopped while it got ready: there's no turn to end yet.
    p.signal?.throwIfAborted();
    const result = await p.agent.ask(text, p.onStep ?? (() => {}));
    if (!result.ok) {
      // Out of quota, it waits for it: it isn't a failure (#508).
      const waiting = await quotaWait();
      if (waiting) throw waiting;
      throw new Error(result.reply.split('\n')[0] || 'el agente no respondió');
    }

    const html = await p.read();
    const answer = readReply(result.reply);
    // All of it goes against the design: it says so, and writes nothing.
    if (html === null && answer.said && answer.team.length) return { html: null, ...answer };
    if (!html?.trim()) throw new Error('el agente no escribió el prototipo');
    if (html.length > MAX_HTML) throw new Error('el prototipo pasa de 500 KB');

    return { html: html === before ? null : html, ...answer };
  };
}

// `from`: the page it starts from, when there's one. `idleMs`: how long its
// process stays up between changes (live.ts). `signal`: aborted, its turn ends.
export async function openMaker(
  request: PortalRequest,
  opts: { from?: string; idleMs?: number; signal?: AbortSignal; onStep?: (line: string) => void; now: () => Promise<PortalRequest> },
): Promise<PageMaker> {
  // A round and the changes asked live never share theirs: one may be closing while the other opens.
  const kind = opts.idleMs ? 'portal-live-P' : 'portal-proto-P';
  const dir = join(activeRepo().worktreeBasePath, `${kind}-${request.number}`);
  const home = sessionHome(kind, request.number);
  const drop = async () => {
    try {
      await releaseCheckout(dir);
      await rm(dir, { recursive: true, force: true });
      await host()
        .exec('git', ['worktree', 'prune'], { cwd: activeRepo().productRepoPath })
        .catch(() => {});
      await rm(home, { recursive: true, force: true });
    } catch (error) {
      log.error(`portal: no se pudo borrar lo que dejó el prototipo del pedido P-${request.number}`, error);
    }
  };
  // One a process before this left.
  await drop();

  try {
    const user = await checkout(dir, `pedido P-${request.number} (prototipo)`);
    const folder = join(dir, FOLDER);
    await host().fs.mkdir(folder, { recursive: true });
    const conversation = await stageImages(conversationOf(request), folder);
    if (opts.from !== undefined) await host().fs.writeFile(join(dir, FILE), opts.from);
    if (user) await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, folder]);
    // Root's, and only crossed by its user to the agent's own.
    await host().fs.mkdir(home, { recursive: true, mode: 0o711 });
    const agent = new TurnAgent(
      {
        cwd: dir,
        user,
        model: agentModelFor('spec-prototype') || undefined,
        effort: agentEffortFor('spec-prototype') || undefined,
        pluginDir: PLUGIN_DIR,
        label: `pedido P-${request.number} (prototipo)`,
        access: 'edit',
        configDir: agentDirOf(home),
      },
      null,
      undefined,
      opts.idleMs ? { idleMs: opts.idleMs } : {},
    );
    opts.signal?.addEventListener('abort', () => void agent.stop());
    const appPath = await appPathOf(dir, request.app);

    return {
      make: pageTurns({
        agent,
        request: opts.now,
        appPath,
        design: await designGuide(dir, appPath),
        // What was said since goes without its images: they were there when it opened.
        conversation: async () => [
          ...conversation,
          ...conversationOf(await opts.now())
            .slice(conversation.length)
            .map((m) => ({ ...m, images: [] })),
        ],
        read: () => read(dir, user),
        ...(opts.onStep ? { onStep: opts.onStep } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      }),
      close: async () => {
        await agent.stop().catch(() => {});
        await drop();
      },
    };
  } catch (error) {
    await drop();
    throw error;
  }
}

async function checkout(dir: string, purpose: string): Promise<AgentUser | null> {
  const repo = activeRepo().productRepoPath;
  const base = activeRepo().worktreeBaseRef ?? config.worktreeBaseRef;
  const ref = base.startsWith('origin/') ? base : `origin/${base}`;
  await host()
    .exec('git', ['fetch', '--quiet', 'origin'], { cwd: repo })
    .catch(() => {});
  await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
  if (agentUsersOn()) return leasedCloneAt(dir, ref, purpose);

  await host().exec('git', ['worktree', 'add', '--detach', dir, ref], { cwd: repo });
  return null;
}

// As the agent's own user: a link it left in its place reaches only what it could read.
async function read(dir: string, user: AgentUser | null): Promise<string | null> {
  const opts = { cwd: dir, maxBuffer: 4 * MAX_HTML };

  return host()
    .exec('cat', [FILE], user ? asAgent(user, opts) : opts)
    .then(
      ({ stdout }) => stdout,
      () => null,
    );
}
