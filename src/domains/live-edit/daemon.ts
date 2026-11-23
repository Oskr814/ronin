// A live edit session's own process (#752), for as long as the session is
// open: the agent (claude.ts), the proxy in front of the preview's app
// (proxy.ts) and the session itself (session.ts). worker.ts starts it as an
// app's process, so the runner's drain doesn't wait for it: like the
// preview's dev servers, it goes with the runner.
//
// It holds the preview's lock the whole time: the sweep doesn't move the
// preview to a new commit, nor take it down for its TTL, and a /preview
// waits. When it ends, the preview's URL points at the app again, the time
// it was open doesn't count toward the TTL, and the preview catches up with
// the PR (the session's own commit, or someone else's).
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { config } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import { repoVocabularies } from '@domains/items/vocabulary.js';
import { getPrHead } from '@platform/github/github.js';
import { fetchPrHead } from '@platform/git/worktree.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { repoAccount } from '@platform/agents/repo-agent.js';
import { agentEffortFor, agentModelFor } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { checkoutAgent } from '@domains/product-app/runtime.js';
import {
  acquirePreviewLock,
  launchPreviewWorker,
  pausePreviewTtl,
  pointPreviewAt,
  previewDirFor,
  readPreviewOf,
  releasePreviewLock,
} from '@domains/previews/index.js';
import { LiveClaude } from './claude.js';
import { headMessage, headSha, headTree, reset, snapshot, type LiveCheckout } from './checkout.js';
import { createLiveProxy } from './proxy.js';
import { checkoutOps, LiveSession } from './session.js';
import { PLUGIN_DIR, workspaceInstructions } from '@platform/agents/agent-task.js';
import { getSession, updateSession, useToken, type LiveOutcome } from './store.js';
import { handWorkersTo } from '@platform/workers/worker-launch.js';

export interface LiveDaemonRequest {
  repo: string;
  prNumber: number;
  session: string;
}

const request = workerRequest<LiveDaemonRequest>();

const OUTCOMES: LiveOutcome[] = ['committed', 'amended', 'discarded', 'empty', 'failed', 'lost'];
const outcomeOf = (outcome: string | undefined): LiveOutcome => (OUTCOMES.includes(outcome as LiveOutcome) ? (outcome as LiveOutcome) : 'lost');
const HEAD_POLL_MS = 60_000;

async function main(): Promise<void> {
  const db = getDb();
  if (!db) throw new Error('una sesión en vivo necesita la base de datos de ronin');
  // The workers it starts (the preview's update when it ends) go through the
  // queue, as the API's do: they're the runner's jobs, not this process's.
  handWorkersTo((name, req) => {
    db.insertInto('jobs')
      .values({ kind: 'worker', repo: request.repo, payload: JSON.stringify({ name, request: req }), dedupe_key: null, status: 'queued' })
      .execute()
      .catch((error) => log.error(`no se pudo encolar el worker ${name}`, error));
  });
  const row = await getSession(db, request.session);
  if (!row || row.status !== 'starting') throw new Error(`la sesión ${request.session} no está por arrancar`);

  const fail = async (why: string) => {
    log.error(`sesión en vivo ${request.session} (#${request.prNumber}): ${why}`);
    await updateSession(db, request.session, { status: 'closed', outcome: 'failed', error: why, pid: null, control: null });
  };

  await withProductRepo(request.repo, async () => {
    const prNumber = request.prNumber;
    if (!(await acquirePreviewLock(prNumber))) {
      await fail('la preview se está levantando o actualizando: vuelve a intentarlo en un momento');
      return;
    }
    const startedAt = Date.now();
    let proxyUp = false;
    try {
      const state = await readPreviewOf(prNumber);
      const main = state?.published?.[0];
      if (!state || !main) {
        await fail('la preview no está arriba');
        return;
      }
      const pr = await getPrHead(prNumber);
      if (pr.state !== 'OPEN' || pr.isCrossRepository) {
        await fail('solo se edita en vivo un pull request abierto de este repositorio');
        return;
      }

      const dir = previewDirFor(prNumber);
      const checkout: LiveCheckout = { dir, repo: activeRepo().productRepoPath, user: await checkoutAgent(dir) };
      const base = await headSha(checkout);
      // What an earlier session that didn't end left in the checkout goes:
      // the preview is the PR's head again before this one starts.
      if ((await snapshot(checkout)) !== (await headTree(checkout))) {
        log.info(`sesión en vivo #${prNumber}: el checkout tenía cambios de una sesión anterior, se descartan`);
        await reset(checkout, base);
      }

      const { account, claudeConfigDir } = repoAccount();
      const agent = new LiveClaude({
        command: config.claudeCommand,
        cwd: dir,
        user: checkout.user,
        account,
        claudeConfigDir,
        model: agentModelFor('live-edit') || undefined,
        effort: agentEffortFor('live-edit') || undefined,
        pluginDir: PLUGIN_DIR,
        label: `live-edit #${prNumber}`,
      });
      await agent.start();

      const session = new LiveSession({
        id: request.session,
        prNumber,
        owner: row.owner,
        branch: pr.headRefName,
        base,
        lastCommit: await headMessage(checkout),
        change: await changeWord(db, request.repo),
        intro: await intro(prNumber, pr.headRefName),
        filesUrl: config.dashboard.url ? `${config.dashboard.url.replace(/\/$/, '')}/${request.repo}/pull/${prNumber}?tab=files` : null,
        db,
        agent,
        ops: checkoutOps(checkout, base, pr.headRefName),
      });
      agent.onExit((why) => session.lost(why));

      const control = randomBytes(24).toString('base64url');
      const proxy = createLiveProxy({
        target: main.local,
        control,
        session,
        enter: (token) => useToken(db, request.session, token),
        touch: () => void updateSession(db, request.session, { active: true }).catch(() => {}),
      });
      await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
      const port = (proxy.address() as AddressInfo).port;
      await pointPreviewAt(prNumber, port);
      proxyUp = true;
      await updateSession(db, request.session, {
        status: 'open',
        baseSha: base,
        headRef: pr.headRefName,
        appName: state.appName,
        previewUrl: state.url,
        pid: process.pid,
        control: { port, token: control },
      });
      log.info(`sesión en vivo #${prNumber}: abierta por ${row.owner} en ${state.url} (proxy en ${port})`);

      // A commit pushed to the PR meanwhile: the chat says so.
      const watch = setInterval(() => {
        getPrHead(prNumber)
          .then(async (now) => {
            if (now.headRefOid === base) return;
            await fetchPrHead(prNumber, now.headRefOid).catch(() => {});
            session.headMoved(now.headRefOid, now.title);
          })
          .catch(() => {});
      }, HEAD_POLL_MS);

      const ended = new Promise<string>((resolve) => session.onEnd(resolve));
      const signal = new Promise<string>((resolve) => {
        process.once('SIGTERM', () => resolve('signal'));
        process.once('SIGINT', () => resolve('signal'));
      });
      const outcome = await Promise.race([ended, signal]);
      clearInterval(watch);
      if (outcome === 'signal') session.lost('el proceso de la sesión se detuvo');

      const view = session.view('owner');
      await updateSession(db, request.session, {
        status: 'closed',
        outcome: outcomeOf(view.ended?.outcome),
        pid: null,
        control: null,
        ...(view.ended?.message ? { error: view.ended.message } : {}),
      });
      // Its last events reach the chat before the proxy goes.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await agent.stop();
      proxy.close();
      proxy.closeAllConnections();
      log.info(`sesión en vivo #${prNumber}: terminó (${view.ended?.outcome ?? 'lost'})`);
    } catch (error) {
      await fail(`no se pudo abrir: ${(error as Error).message.split('\n')[0]}`);
      throw error;
    } finally {
      if (proxyUp)
        await pointPreviewAt(prNumber, null).catch((error) => log.error(`sesión en vivo #${prNumber}: la preview no volvió a apuntar a la aplicación`, error));
      await pausePreviewTtl(prNumber, Date.now() - startedAt).catch(() => {});
      await releasePreviewLock(prNumber);
      // The preview catches up with the PR: the session's commit, or someone else's.
      launchPreviewWorker({ repo: request.repo, prNumber, action: 'update' });
    }
  });
}

// Before the first request: the skill, where it is, and what the
// workspace's team added to it (#739).
async function intro(prNumber: number, branch: string): Promise<string> {
  const instructions = await workspaceInstructions('live-edit');

  return [
    `Usa la skill ronin:live-edit. Eres ronin, en una sesión en vivo sobre la preview del pull request #${prNumber} (rama ${branch}) de ${request.repo}. Los mensajes que siguen son los pedidos de la persona, uno por vez.`,
    instructions.line,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// What the repo's code integration calls a change, for the chat (#611).
async function changeWord(db: Db, repo: string): Promise<{ one: string; the: string }> {
  const words = await repoVocabularies(db, [repo]).catch(() => null);
  const term = words?.[repo]?.change ?? { one: 'cambio', article: 'el' };

  return { one: term.one, the: `${term.article} ${term.one}` };
}

runWorker(`live-edit #${request.prNumber}`, main);
