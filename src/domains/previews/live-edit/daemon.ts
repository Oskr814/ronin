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
import { repoVocabularies } from '@platform/integrations/registry/repo-vocabulary.js';
import { getPrHead } from '@platform/github/github.js';
import { fetchPrHead } from '@platform/git/worktree.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { repoAccount } from '@platform/agents/repo-agent.js';
import { agentEffortFor, agentModelFor } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { checkoutAgent } from '@domains/runtime/app.js';
import { acquirePreviewLock, launchPreviewWorker, pausePreviewTtl, pointPreviewAt, readPreviewOf, releasePreviewLock } from '@domains/previews/preview.js';
import { LiveClaude } from '@platform/agents/live-claude.js';
import { FinishRefused, headMessage, headSha, headTree, keep, reset, resume, snapshot } from '@platform/git/live-checkout.js';
import type { LiveCheckout, LiveOutcome, LiveDaemonRequest } from './types.js';
import { host } from '@platform/host/host.js';
import { createLiveProxy } from './proxy.js';
import { checkoutOps, keptBranch, LiveSession } from './session.js';
import { PLUGIN_DIR, workspaceInstructions } from '@platform/agents/agent-task.js';
import { getSession, lastClosedOf, supersedeKept, updateSession, useToken } from './store.js';
import { handWorkersTo } from '@platform/workers/worker-launch.js';
import { workshopLock } from '@platform/agents/workshop.js';
import { tryLockResource, unlockResource } from '@platform/locks/locks.js';

const request = workerRequest<LiveDaemonRequest>();

const OUTCOMES: LiveOutcome[] = ['committed', 'amended', 'discarded', 'empty', 'kept', 'failed', 'lost'];
const outcomeOf = (outcome: string | undefined): LiveOutcome => (OUTCOMES.includes(outcome as LiveOutcome) ? (outcome as LiveOutcome) : 'lost');
const HEAD_POLL_MS = 60_000;
// Without a sign of life from its owner: a warning in the chat at 50
// minutes, and at 60 it closes, keeping what's pending on a branch apart.
export const IDLE_WARN_MS = 50 * 60_000;
export const IDLE_CLOSE_MS = 60 * 60_000;
const IDLE_CHECK_MS = 30_000;
// What a stop signal leaves to keep what's pending before the process goes.
const KEEP_ON_SIGNAL_MS = 30_000;

async function main(): Promise<void> {
  const db = getDb();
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
    let workshop: string | null = null;
    try {
      const state = await readPreviewOf(prNumber);
      const main = state?.published?.[0];
      if (state?.status !== 'up' || !main) {
        await fail('la preview no está arriba');
        return;
      }
      const pr = await getPrHead(prNumber);
      if (pr.state !== 'OPEN' || pr.isCrossRepository) {
        await fail('solo se edita en vivo un pull request abierto de este repositorio');
        return;
      }

      // It writes in the PR's workshop (#898): no run moves it meanwhile.
      const dir = state.dir;
      workshop = workshopLock(dir);
      if (!(await tryLockResource(workshop))) {
        workshop = null;
        await fail('ronin está trabajando en este pull request: vuelve a intentarlo cuando termine');
        return;
      }
      const checkout: LiveCheckout = { dir, repo: activeRepo().productRepoPath, user: await checkoutAgent(dir) };
      const base = await headSha(checkout);
      // What an earlier session that was cut left in the checkout goes to
      // its branch apart, if it can (its files are known), and the preview
      // is the PR's head again before this one starts.
      if ((await snapshot(checkout)) !== (await headTree(checkout))) {
        await rescue(db, checkout, base, pr.headRefName);
        await reset(checkout, base);
      }
      // Changes an earlier session kept, taken up again on top of the head.
      let carried: string[] = [];
      if (request.resumeFrom) {
        const from = await getSession(db, request.resumeFrom);
        if (!from?.leftover || from.leftover.state !== 'kept') {
          await fail('esos cambios ya no están guardados');
          return;
        }
        await rootGit(checkout.repo, ['fetch', '--quiet', 'origin', `+refs/heads/${from.leftover.branch}:refs/ronin/live/kept/${from.leftover.branch}`]).catch(
          () => {},
        );
        try {
          carried = await resume(checkout, from.leftover.sha);
        } catch (error) {
          await fail(error instanceof FinishRefused ? error.message : `no se pudieron retomar los cambios: ${(error as Error).message.split('\n')[0]}`);
          return;
        }
        await updateSession(db, from.id, { leftoverState: 'resumed' });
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
        carried,
        filesUrl: config.dashboard.url ? `${config.dashboard.url.replace(/\/$/, '')}/${request.repo}/pull/${prNumber}?tab=files` : null,
        db,
        agent,
        ops: checkoutOps(checkout, base, pr.headRefName),
      });
      agent.onExit((why) => session.lost(why));
      await session.start();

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

      // Without a sign of life from its owner, it warns and then closes.
      const idle = setInterval(() => void session.checkIdle(Date.now(), IDLE_WARN_MS, IDLE_CLOSE_MS).catch(() => {}), IDLE_CHECK_MS);

      const ended = new Promise<string>((resolve) => session.onEnd(resolve));
      const signal = new Promise<string>((resolve) => {
        process.once('SIGTERM', () => resolve('signal'));
        process.once('SIGINT', () => resolve('signal'));
      });
      const outcome = await Promise.race([ended, signal]);
      clearInterval(watch);
      clearInterval(idle);
      // Going (the runner is redeployed): what's pending to its branch
      // apart, if there's time.
      if (outcome === 'signal') {
        await Promise.race([session.keep('lost'), new Promise((resolve) => setTimeout(resolve, KEEP_ON_SIGNAL_MS))]);
        session.lost('el proceso de la sesión se detuvo');
      }

      const view = session.view('owner');
      const ending = view.ended;
      await updateSession(db, request.session, {
        status: 'closed',
        outcome: outcomeOf(ending?.outcome),
        pid: null,
        control: null,
        ...(ending?.message ? { error: ending.message } : {}),
        ...(ending?.reason ? { closeReason: ending.reason } : {}),
        ...(ending?.by ? { closedBy: ending.by } : {}),
        ...(ending?.outcome === 'kept' && ending.branch && ending.sha ? { leftover: { branch: ending.branch, sha: ending.sha } } : {}),
      });
      // The branch apart has this session's changes now: what an earlier one kept there is gone.
      if (ending?.outcome === 'kept') await supersedeKept(db, request.repo, prNumber, request.session).catch(() => {});
      // It took up kept changes and ended with them on the PR or thrown away: the branch apart goes.
      else if (request.resumeFrom && ending?.outcome !== 'lost')
        await rootGit(checkout.repo, ['push', '--quiet', 'origin', `:refs/heads/${keptBranch(pr.headRefName)}`]).catch(() => {});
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
      if (workshop) await unlockResource(workshop).catch(() => {});
      await releasePreviewLock(prNumber);
      // The preview catches up with the PR: the session's commit, or someone else's.
      launchPreviewWorker({ repo: request.repo, prNumber, action: 'update' });
    }
  });
}

const rootGit = async (repo: string, args: string[]) => (await host().exec('git', args, { cwd: repo })).stdout.trim();

// What a session that was cut (its process went before keeping anything)
// left in the checkout: its files, as the database has them, to its branch
// apart. Anything else there (the dev server's) is the reset's.
async function rescue(db: Db, checkout: LiveCheckout, base: string, headRef: string): Promise<void> {
  const last = await lastClosedOf(db, request.repo, request.prNumber);
  const paths = last && !last.leftover && (last.outcome === 'lost' || last.outcome === 'failed') ? last.files.map((f) => f.path) : [];
  if (!last || !paths.length) {
    log.info(`sesión en vivo #${request.prNumber}: el checkout tenía cambios que no son de una sesión cortada, se descartan`);
    return;
  }
  try {
    const branch = keptBranch(headRef);
    const sha = await keep(checkout, { base, paths, branch, message: `Cambios sin guardar de la sesión en vivo de ${last.owner}` });
    await updateSession(db, last.id, { outcome: 'kept', closeReason: 'lost', leftover: { branch, sha } });
    await supersedeKept(db, request.repo, request.prNumber, last.id);
    log.info(`sesión en vivo #${request.prNumber}: lo que dejó la sesión cortada de ${last.owner} quedó en ${branch}`);
  } catch (error) {
    log.error(`sesión en vivo #${request.prNumber}: no se pudo guardar lo que dejó la sesión cortada`, error);
  }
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
