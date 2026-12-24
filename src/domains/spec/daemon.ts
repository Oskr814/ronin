// A spec's conversation's turns (#772, #841, #931), in a process of its own
// that worker.ts starts: one after another while the team's messages are
// queued, in a process of the agent that stays up between them
// (platform/agents/conversation/), so the next message is answered at once
// and one written while it answers reaches that answer. The agent works in
// a checkout of the spec's branch, of a user of its own, that lives as long
// as the session. After IDLE_MS without messages, the process ends and the
// session is idle: the next message starts another, which resumes the
// agent's session. Stopping the spec closes it, and the process (or one
// started for it) takes its things down. Nothing imports this file: it runs
// as soon as it loads (worker.ts names it by SPEC_DAEMON, in constants.ts).
import { mkdir } from 'node:fs/promises';
import { config, agentEffortFor, agentModelFor } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import { repoAgent } from '@platform/agents/repo-agent.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { agentDirOf } from '@platform/agents/conversation/session.js';
import { PLUGIN_DIR, workspaceInstructions } from '@platform/agents/agent-task.js';
import { TurnAgent } from '@platform/agents/conversation/agent.js';
import { serveTurns } from '@platform/agents/conversation/serve.js';
import { stopEventHub } from '@platform/events/bus.js';
import { log } from '@platform/logger.js';
import { quotaWait, answersWhen } from '@platform/quotas/gate.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { repoVocabularies } from '@platform/integrations/registry/repo-vocabulary.js';
import { SpecConversation } from './conversation.js';
import type { SpecDaemonRequest } from './types.js';
import { issueTextOf } from './issue.js';
import { claimStart, getSession, hasQueued, SPEC_EVENT, updateSession, type SpecSession } from './store.js';
import { introOf } from './turn.js';
import { homeDirFor } from './paths.js';
import { cleanUp } from './cleanup.js';
import { migrateLegacySpec } from './migrate.js';
import { readyCheckout, type ReadyCheckout } from './checkout.js';
import { opsOf } from './ops.js';
import { SpecPrototyper } from './prototyper.js';
import { pendingPrototypes } from './prototypes.js';
import { addMessage, RONIN } from './store.js';
import { chatTalk, wholeTalk } from './talk.js';
import { manifestIn, parseAppManifest } from '@domains/runtime/manifest.js';
import { CHAT_COMMANDS, chatActionNews, startChatActions, type ChatActions } from '@domains/chat/actions/session.js';

const request = workerRequest<SpecDaemonRequest>();

// How long the agent's process waits for the next message.
const IDLE_MS = 10 * 60_000;

runWorker(`spec ${request.session}`, async () => {
  const db = getDb();
  try {
    const row = await getSession(db, request.session);
    if (!row || row.status === 'closed') {
      await withProductRepo(request.repo, () => cleanUp(request.session));
      return;
    }
    if (row.status !== 'starting') throw new Error(`el spec ${request.session} no está por arrancar`);

    await withProductRepo(request.repo, () => serve(db, row));
  } finally {
    // Its connection would keep the process up (#1098).
    await stopEventHub();
  }
});

async function serve(db: Db, row: SpecSession): Promise<void> {
  // One of before #1141 that the script didn't move yet: moved now, and it goes on.
  if (!row.specRepo) row = await migrated(db, row);
  let ready: ReadyCheckout;
  try {
    ready = await readyCheckout(db, row);
  } catch (error) {
    const why = `no se pudo preparar el checkout: ${(error as Error).message.split('\n')[0]}`;
    log.error(`spec ${row.issueKey}: ${why}`);
    await updateSession(db, row.id, { status: 'closed', outcome: 'failed', error: why, pid: null });
    return;
  }

  const home = homeDirFor(row.id);
  // Root's, and only crossed by the rest (711): its user reaches its own directories in it.
  await mkdir(home, { recursive: true, mode: 0o711 });
  // Aprobar el spec, asked with `ronin-act` as the chat does (#1086): the
  // API checks it and leaves a card for who wrote. What it reads elsewhere
  // (#1146) is a step of its answer.
  const told: { current: SpecConversation | null } = { current: null };
  const acting = await startChatActions({
    repo: request.repo,
    label: `spec ${row.issueKey}`,
    onDone: (step) => told.current?.step(step),
    by: { agent: repoAgent().kind, model: agentModelFor('write-spec') || null },
  });
  try {
    await converse(db, row, ready, home, acting, told);
  } finally {
    await acting.server.close();
  }
}

async function converse(
  db: Db,
  row: SpecSession,
  { checkout, local }: ReadyCheckout,
  home: string,
  acting: ChatActions,
  told: { current: SpecConversation | null },
): Promise<void> {
  const agent = new TurnAgent(
    {
      cwd: checkout.dir,
      user: checkout.user,
      model: agentModelFor('write-spec') || undefined,
      effort: agentEffortFor('write-spec') || undefined,
      pluginDir: PLUGIN_DIR,
      label: `spec ${row.issueKey}`,
      access: 'edit',
      // git only to read, and the web, as the chat in Preguntar (#1146): it
      // writes only the spec, which the team reads before anything is built.
      commands: CHAT_COMMANDS,
      web: true,
      env: acting.env,
      onSpawn: acting.server.bind,
      textSteps: true,
      partialText: true,
      configDir: agentDirOf(home),
    },
    row.agentSession,
    undefined,
    { idleMs: IDLE_MS },
  );
  // The prototypes, in HTML, by an agent of their own (#931).
  let prototyper: SpecPrototyper | null = null;
  const ops = opsOf(db, checkout, row, home, (n) => prototyper?.request(n), local);
  prototyper = new SpecPrototyper({
    db,
    session: row,
    dir: checkout.dir,
    agent: new TurnAgent(
      {
        cwd: checkout.dir,
        user: checkout.user,
        model: agentModelFor('spec-prototype') || undefined,
        effort: agentEffortFor('spec-prototype') || undefined,
        pluginDir: PLUGIN_DIR,
        label: `spec ${row.issueKey} (prototipo)`,
        access: 'edit',
        configDir: agentDirOf(home),
      },
      null,
      undefined,
      { idleMs: IDLE_MS },
    ),
    ops,
    appPath: await appPathOf(checkout.dir, row.appName),
    notice: async (text) => void (await addMessage(db, row, { author: RONIN, text, status: 'notice' })),
    talk: async (since) => wholeTalk(db, (await getSession(db, row.id)) ?? row, since),
  });
  // What a process before this one left on its way.
  for (const p of await pendingPrototypes(db, row.id)) prototyper.request(p.n);
  prototyper.takeAsks();
  const conversation = new SpecConversation({
    db,
    session: row,
    agent,
    change: await changeWord(db, request.repo),
    ops,
    intro: () => introFor(db, row),
    quotaWait: async () => {
      const waiting = await quotaWait();
      return waiting ? answersWhen(waiting) : null;
    },
    talk: async (since) => chatTalk(db, (await getSession(db, row.id)) ?? row, since),
    actions: { asking: acting.asking, news: (conversation, since) => chatActionNews(db, conversation, since, { spec: row.id, heard: acting.heard }) },
  });
  told.current = conversation;
  await conversation.recover();
  log.info(`spec ${row.issueKey}: responde${row.agentSession ? ', retoma la conversación' : ''}`);

  for (;;) {
    await updateSession(db, row.id, { status: 'open', pid: process.pid, error: null });
    const outcome = await serveTurns(
      {
        turn: () => conversation.turn(),
        closed: async () => {
          const now = await getSession(db, row.id);
          return !now || now.status === 'closed';
        },
        busy: () => agent.busy,
        cut: async (why) => {
          conversation.abandon(why === 'stopped' ? 'stopped' : 'cut');
          await agent.stop();
        },
        // A change asked live to a prototype (#931) goes to its agent, not to the conversation.
        hears: (event) => {
          if (event.type !== SPEC_EVENT || event.session !== row.id) return false;
          if (typeof event.prototype !== 'number') return true;
          prototyper.takeAsks();
          return false;
        },
        relay: (event) => conversation.relay(event),
      },
      { lingerMs: IDLE_MS },
    );
    await agent.stop();

    // Closed (stopped, merged): its checkout and the rest go.
    const now = await getSession(db, row.id);
    // A prototype on its way ends first, unless the spec did.
    if (now && now.status !== 'closed') await prototyper.idle();
    await prototyper.stop();
    if (!now || now.status === 'closed') {
      await cleanUp(row.id);
      log.info(`spec ${row.issueKey}: terminó`);
      return;
    }

    await updateSession(db, row.id, { status: 'idle', pid: null });
    // A message that came while it was ending goes on here, unless another job took it.
    if (outcome === 'done' && (await hasQueued(db, row.id)) && (await claimStart(db, row.id, { status: 'idle' }))) continue;

    log.info(`spec ${row.issueKey}: espera el próximo mensaje (${outcome})`);
    return;
  }
}

async function migrated(db: Db, row: SpecSession): Promise<SpecSession> {
  try {
    await migrateLegacySpec(db, row);
  } catch (error) {
    log.error(`spec ${row.issueKey}: no se pudo migrar al git de specs`, error);
  }

  return (await getSession(db, row.id)) ?? row;
}

async function introFor(db: Db, row: SpecSession): Promise<string> {
  const [issue, instructions] = await Promise.all([issueTextOf(db, row), workspaceInstructions('write-spec')]);
  const base = (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');

  return introOf({
    repo: request.repo,
    issue,
    appName: row.appName,
    specDir: row.specDir,
    base,
    instructions: instructions.line,
  });
}

// What the repo's code integration calls a change, for the conversation (#611).
async function changeWord(db: Db, repo: string): Promise<{ one: string }> {
  const words = await repoVocabularies(db, [repo]).catch(() => null);

  return { one: words?.[repo]?.change?.one ?? 'pull request' };
}

// The app's folder in the repo, from its manifest: where its DESIGN.md and its CSS are.
async function appPathOf(dir: string, appName: string | null): Promise<string | null> {
  if (!appName) return null;
  try {
    const manifest = await manifestIn(dir, activeRepo());
    return manifest ? (parseAppManifest(manifest.raw).apps[appName]?.path ?? null) : null;
  } catch {
    return null;
  }
}
