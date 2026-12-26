// A person's session of ronin in a conversation (#1079), in a process of its
// own that worker.ts starts: one turn after another while they write, with
// the agent's process up between them (platform/agents/conversation/). After
// IDLE_MS without messages it ends and the session is idle: the next message
// starts another, which resumes the agent's session. It also ends to make
// room for another person's (capacity.ts), and starts over when the item's
// branch changes. Nothing imports this file: it runs as soon as it loads
// (worker.ts names it by CHAT_DAEMON, in constants.ts).
import { mkdir } from 'node:fs/promises';
import { agentEffortFor, agentModelFor, config } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import { eventHub, stopEventHub } from '@platform/events/bus.js';
import { log } from '@platform/logger.js';
import { activeRepo, withActiveRepo } from '@platform/agents/repo-context.js';
import { entryWithConnection } from '@platform/agents/agent-entry.js';
import { repoAccount, repoAgent } from '@platform/agents/repo-agent.js';
import { PLUGIN_DIR } from '@platform/agents/agent-task.js';
import { TurnAgent } from '@platform/agents/conversation/agent.js';
import { handFiles, ownFiles } from '@platform/agents/conversation/hand-files.js';
import { serveTurns, type ServeEnd } from '@platform/agents/conversation/serve.js';
import { agentDirOf, sessionKept } from '@platform/agents/conversation/session.js';
import { quotaWait, answersWhen } from '@platform/quotas/gate.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { failChatChanges } from '@domains/review/companion/chat-changes.js';
import { BUILD_COMMANDS } from '@domains/review/companion/commit.js';
import { runServices } from '@domains/runtime/services.js';
import { aboutOf } from './about.js';
import { partsTalk, placeOfTurn } from './parts-talk.js';
import { specTalk } from './spec.js';
import { changeOps } from './change-ops.js';
import { execOnItem, logsOnItem, restartOnItem, type PreviewExec, type PreviewLogs, type PreviewRestart } from './actions/preview.js';
import { CHAT_COMMANDS, chatActionNews, startChatActions, type ChatBy } from './actions/session.js';
import { waitPlace } from './capacity.js';
import { baseBranch, readyCheckout, type ChatCheckout } from './checkout.js';
import { CHAT_CONTROL, CHAT_EVENT } from './constants.js';
import { ChatConversation } from './conversation.js';
import { quotaText, refuse, waitFor } from './lines.js';
import { homeDirFor } from './paths.js';
import { claimPid, claimStart, getConversation, getSession, hasQueued, updateSession } from './store.js';
import { blockedText, introOf } from './turn.js';
import { blockOf } from './blocked.js';
import { keepsSession } from './switch.js';
import { agentModelsOf } from '@platform/agents/agent-models.js';
import type { ChatControl, ChatDaemonRequest, Conversation } from './types.js';

const request = workerRequest<ChatDaemonRequest>();
const { login } = request;

// How long it waits for the next message.
const IDLE_MS = 15 * 60_000;
const TOUCH_MS = 5 * 60_000;

// What it was told since it started.
const told: { branch: string | null; leaving: boolean; current: ChatConversation | null; connection?: string | null } = {
  branch: request.branch,
  leaving: false,
  current: null,
};

runWorker(`chat ${request.conversation}`, async () => {
  const db = getDb();
  try {
    const conversation = await getConversation(db, request.conversation);
    if (!conversation) return;
    // Another process is already its own.
    if (!(await claimPid(db, conversation, login, process.pid))) return;

    listen(conversation);
    await withProductRepo(request.repo, () => serveAll(db, conversation)).catch(async (error: unknown) => {
      await refuse(db, conversation, login, whyOf(error));
      throw error;
    });
  } finally {
    // Its connection would keep the process up.
    await stopEventHub();
  }
});

const whyOf = (error: unknown) => (error as Error).message.split('\n')[0]!;

// Before anything else hears the bus: what it's told is noted by then.
function listen(conversation: Conversation): void {
  eventHub()?.subscribe((event) => {
    if (!isControl(event, conversation)) return;
    const control = event as unknown as ChatControl;
    if (control.branch !== undefined) told.branch = control.branch;
    if (control.connection !== undefined) told.connection = control.connection;
    if (control.pause) told.leaving = true;
    if (control.stop) told.current?.interrupt();
  });
}

const isControl = (event: Record<string, unknown>, conversation: Conversation) =>
  event.type === CHAT_CONTROL && event.conversation === conversation.id && event.login === login;

async function serveAll(db: Db, conversation: Conversation): Promise<void> {
  for (;;) {
    const end = await serve(db, conversation);
    await updateSession(db, conversation, login, { status: 'idle', pid: null });
    // A message that came while it was ending goes on here, unless another
    // process took it. Not without quota, nor when the runner is going: the tick wakes it.
    const more =
      (end === 'done' || end === 'closed') &&
      (await hasQueued(db, conversation.id, login)) &&
      (await claimStart(db, conversation, login, { status: 'idle' })) &&
      (await claimPid(db, conversation, login, process.pid));
    if (!more) {
      log.info(`chat ${conversation.id}: espera el próximo mensaje (${end})`);

      return;
    }
    told.leaving = false;
  }
}

async function quotaUntil(): Promise<string | null> {
  const waiting = await quotaWait();

  return waiting ? answersWhen(waiting) : null;
}

// With the agent connection the person chose (#1302), or the workspace's
// default: its quota, its account, its levels.
async function serve(db: Db, conversation: Conversation): Promise<ServeEnd> {
  const chosen = (await getSession(db, conversation.id, login))?.connectionId ?? null;
  told.connection = chosen;
  const entry = chosen ? await entryWithConnection(db, activeRepo(), chosen) : activeRepo();

  return withActiveRepo(entry, () => serveWith(db, conversation, chosen));
}

// The session, on the branch its item has now, until it ends or that changes.
async function serveWith(db: Db, conversation: Conversation, chosen: string | null): Promise<ServeEnd> {
  const until = await quotaUntil();
  if (until !== null) {
    await waitFor(db, conversation, login, quotaText(until));

    return 'quota';
  }
  if (!(await waitPlace(db, conversation, login, { pid: process.pid, max: config.chatMaxLive }))) return 'done';

  const { branch } = told;
  let checkout: ChatCheckout;
  const home = homeDirFor(conversation.id, login);
  try {
    checkout = await readyCheckout(conversation, branch);
    // Root's, and only crossed by the rest (711): its user reaches its own directories in it.
    await mkdir(home, { recursive: true, mode: 0o711 });
    await ownFiles(home, checkout.user);
  } catch (error) {
    log.error(`chat ${conversation.id}: no se pudo preparar el código`, error);
    await refuse(db, conversation, login, `no se pudo preparar el código: ${whyOf(error)}`);

    return 'done';
  }

  const touching = setInterval(() => void checkout.touch().catch(() => {}), TOUCH_MS);
  try {
    return await converse(db, conversation, branch, checkout, home, chosen);
  } finally {
    clearInterval(touching);
  }
}

// Who serves the model the chat runs with: the one chosen, or its level's.
async function chatProvider(kind: string, chosen: string | null): Promise<string | null> {
  const model = chosen ?? agentModelFor('chat');
  const listed = (await agentModelsOf(kind, repoAccount().account))?.models ?? [];

  return listed.find((m) => m.value === model)?.provider ?? null;
}

async function converse(
  db: Db,
  conversation: Conversation,
  branch: string | null,
  checkout: ChatCheckout,
  home: string,
  chosen: string | null,
): Promise<ServeEnd> {
  const session = (await getSession(db, conversation.id, login))!;
  const kind = repoAgent().kind;
  // Its agent, and which connection (#1302): the kind alone, the workspace's default.
  const place = { agent: chosen ? `${kind}:${chosen}` : kind, checkout: checkout.dir };
  // Only with the same agent in the same folder. An issue that got its
  // branch reads another one, and whether `--resume` goes on with a session
  // made in another folder is still to be checked (#1079): until then it
  // starts a new context with what was said, which always works.
  // Another connection goes on with it when the same CLI runs it with a model of Anthropic's (#1302).
  const kept =
    session.agentSession !== null &&
    (session.agent === place.agent || keepsSession(session.agent, { kind, provider: await chatProvider(kind, session.model) })) &&
    session.checkout === place.checkout &&
    (await sessionKept(session.agentSession, agentDirOf(home)));

  // What the agent may ask for with `ronin-act` (#1081): the API checks it
  // and does it, or leaves a card for whoever wrote the message.
  const entry = activeRepo();
  const repo = entry.productRepo;
  const by: ChatBy = { agent: kind, model: null };
  // The compose's services, for the tests of a turn in Cambiar (#1190): up
  // on the first services.up, down when the conversation ends.
  const services = branch !== null && checkout.workshop ? runServices({ checkoutDir: checkout.dir, owner: checkout.user }) : undefined;
  const acting = await startChatActions({
    conversation: conversation.id,
    repo,
    label: `chat ${conversation.id}`,
    onDone: (step) => told.current?.step(step),
    by,
    // The data of the item's preview, in both modes: the workspace's chat has no item.
    ...(conversation.kind === 'item'
      ? {
          execInPreview: (asked: PreviewExec) => execOnItem(entry, asked),
          logsOfPreview: (asked: PreviewLogs) => logsOnItem(entry, asked),
          restartPreview: (asked: PreviewRestart) => restartOnItem(entry, asked),
        }
      : {}),
    ...(services ? { services } : {}),
  });
  const chat = new ChatConversation({
    db,
    conversation,
    session,
    agent: (resume, choice) => {
      // The last chosen, for what it couldn't do (#1143).
      by.model = (choice.model ?? agentModelFor('chat')) || null;

      return new TurnAgent(
        {
          cwd: checkout.dir,
          user: checkout.user,
          model: by.model ?? undefined,
          effort: (choice.effort ?? agentEffortFor('chat')) || undefined,
          pluginDir: PLUGIN_DIR,
          label: `chat ${conversation.id}`,
          // In Cambiar, also the repository's build tools, as the companion's changes (#1079).
          access: choice.mode === 'change' ? 'edit' : 'read',
          // In both, git only to read (`ronin-git`, #959).
          commands: choice.mode === 'change' ? [...BUILD_COMMANDS, 'git rm', ...CHAT_COMMANDS] : CHAT_COMMANDS,
          // In Preguntar, also the web: to answer, not to change anything.
          web: choice.mode !== 'change',
          env: acting.env,
          onSpawn: acting.server.bind,
          textSteps: true,
          partialText: true,
          configDir: agentDirOf(home),
        },
        resume,
        undefined,
        { idleMs: IDLE_MS },
      );
    },
    resume: kept ? session.agentSession : null,
    place,
    ops: {
      hand: (messages) => handFiles(home, checkout.user, messages),
      refresh: checkout.refresh,
    },
    intro: async () =>
      introOf({
        repo,
        branch,
        base: baseBranch(),
        about: await aboutOf(db, conversation, branch),
        acts: true,
        workspace: conversation.kind === 'workspace',
      }),
    actions: { asking: acting.asking, news: (since) => chatActionNews(db, conversation.id, since, { heard: acting.heard }) },
    // A work's block is said in its own chat, never in the workspace's (#1083).
    ...(conversation.kind === 'item'
      ? {
          blocked: async () => {
            const block = await blockOf(db, conversation);

            return block ? blockedText(block) : null;
          },
          spec: (since: string | null) => specTalk(db, conversation, since),
          parts: (since: string | null) => partsTalk(db, conversation, since),
          page: () => placeOfTurn(db, conversation),
        }
      : {}),
    // Cambiar, in the branch's workshop: the one its checkout is.
    ...(branch !== null && checkout.workshop
      ? { change: changeOps({ db, repo, branch, dir: checkout.dir, user: checkout.user, conversation: conversation.id, label: `chat ${conversation.id}` }) }
      : {}),
    quotaWait: quotaUntil,
    // Chosen in the page while it's up (PATCH /api/chat/session): from the next turn.
    choice: async () => {
      const now = (await getSession(db, conversation.id, login)) ?? session;

      return { model: now.model, effort: now.effort };
    },
  });
  told.current = chat;
  await chat.recover();
  await failChatChanges(db, conversation.id, login, 'el cambio se cortó porque ronin se reinició: vuelve a pedirlo');
  log.info(`chat ${conversation.id}: responde${kept ? ', retoma la conversación' : ''}`);

  try {
    return await serveTurns(
      {
        turn: () => chat.turn(),
        // Asked for its place, or with its branch changed, it ends after its turn.
        // Or with another agent connection chosen (#1302).
        closed: async () =>
          told.leaving || told.branch !== branch || (told.connection !== undefined && told.connection !== chosen)
            ? !chat.busy
            : (await getConversation(db, conversation.id)) === null,
        busy: () => chat.busy,
        cut: async () => {
          chat.abandon();
          await chat.stop();
        },
        hears: (event) => isControl(event, conversation) || (event.type === CHAT_EVENT && event.conversation === conversation.id),
        relay: () => chat.relay(),
      },
      { lingerMs: IDLE_MS },
    );
  } finally {
    told.current = null;
    await chat.stop();
    await acting.server.close();
    await services?.close();
  }
}
