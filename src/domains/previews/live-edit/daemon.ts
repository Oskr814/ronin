// The chat over a preview's own process (#752), for as long as it's open:
// the proxy in front of the preview's app (proxy.ts) and the chat itself
// (relay.ts). Since #898, part 6b, it has no agent nor checkout of its own:
// what's asked goes to the PR's companion, which makes each change in the
// PR's workshop, the one the preview runs from. worker.ts starts it as an
// app's process, so the runner's drain doesn't wait for it: like the
// preview's dev servers, it goes with the runner.
//
// It holds the preview's lock the whole time: the sweep doesn't move the
// preview to a new commit, nor take it down for its TTL, and a /preview
// waits. When it ends, the preview's URL points at the app again, the time
// it was open doesn't count toward the TTL, and the preview catches up with
// the PR. The changes stay as they are: they're the PR's.
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { config } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import { repoVocabularies } from '@platform/integrations/registry/repo-vocabulary.js';
import { getPrHead } from '@platform/github/github.js';
import { log } from '@platform/logger.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { acquirePreviewLock, launchPreviewWorker, pausePreviewTtl, pointPreviewAt, readPreviewOf, releasePreviewLock } from '@domains/previews/preview.js';
import type { LiveOutcome, LiveDaemonRequest } from './types.js';
import { createLiveProxy } from './proxy.js';
import { ChatRelay } from './relay.js';
import { getSession, updateSession, useToken } from './store.js';
import { handWorkersTo } from '@platform/workers/worker-launch.js';

const request = workerRequest<LiveDaemonRequest>();

const OUTCOMES: LiveOutcome[] = ['committed', 'amended', 'discarded', 'empty', 'kept', 'failed', 'lost'];
const outcomeOf = (outcome: string | undefined): LiveOutcome => (OUTCOMES.includes(outcome as LiveOutcome) ? (outcome as LiveOutcome) : 'lost');
// Without a sign of life from its owner: a warning in the chat at 50
// minutes, and at 60 it closes.
export const IDLE_WARN_MS = 50 * 60_000;
export const IDLE_CLOSE_MS = 60 * 60_000;
const IDLE_CHECK_MS = 30_000;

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
    log.error(`chat de la preview ${request.session} (#${request.prNumber}): ${why}`);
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
      if (state?.status !== 'up' || !main) {
        await fail('la preview no está arriba');
        return;
      }
      const pr = await getPrHead(prNumber);
      if (pr.state !== 'OPEN' || pr.isCrossRepository) {
        await fail('solo se piden cambios en un pull request abierto de este repositorio');
        return;
      }

      const chat = new ChatRelay({
        id: request.session,
        repo: request.repo,
        prNumber,
        owner: row.owner,
        branch: pr.headRefName,
        head: pr.headRefOid,
        lastCommit: { subject: pr.title, author: '' },
        change: await changeWord(db, request.repo),
        filesUrl: config.dashboard.url ? `${config.dashboard.url.replace(/\/$/, '')}/${request.repo}/pull/${prNumber}?tab=files` : null,
        db,
      });
      await chat.start();

      const control = randomBytes(24).toString('base64url');
      const proxy = createLiveProxy({
        target: main.local,
        control,
        session: chat,
        enter: (token) => useToken(db, request.session, token),
        touch: () => void updateSession(db, request.session, { active: true }).catch(() => {}),
      });
      await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
      const port = (proxy.address() as AddressInfo).port;
      await pointPreviewAt(prNumber, port);
      proxyUp = true;
      await updateSession(db, request.session, {
        status: 'open',
        baseSha: pr.headRefOid,
        headRef: pr.headRefName,
        appName: state.appName,
        previewUrl: state.url,
        pid: process.pid,
        control: { port, token: control },
      });
      log.info(`chat de la preview #${prNumber}: abierto por ${row.owner} en ${state.url} (proxy en ${port})`);

      // Without a sign of life from its owner, it warns and then closes.
      const idle = setInterval(() => chat.checkIdle(Date.now(), IDLE_WARN_MS, IDLE_CLOSE_MS), IDLE_CHECK_MS);

      const ended = new Promise<string>((resolve) => chat.onEnd(resolve));
      const signal = new Promise<string>((resolve) => {
        process.once('SIGTERM', () => resolve('signal'));
        process.once('SIGINT', () => resolve('signal'));
      });
      const outcome = await Promise.race([ended, signal]);
      clearInterval(idle);
      if (outcome === 'signal') chat.lost('el proceso del chat se detuvo');

      const ending = chat.view('owner').ended;
      await updateSession(db, request.session, {
        status: 'closed',
        outcome: outcomeOf(ending?.outcome),
        pid: null,
        control: null,
        ...(ending?.message ? { error: ending.message } : {}),
        ...(ending?.reason ? { closeReason: ending.reason } : {}),
        ...(ending?.by ? { closedBy: ending.by } : {}),
      });
      // Its last events reach the chat before the proxy goes.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      chat.stopTimers();
      proxy.close();
      proxy.closeAllConnections();
      log.info(`chat de la preview #${prNumber}: se cerró (${ending?.outcome ?? 'lost'})`);
    } catch (error) {
      await fail(`no se pudo abrir: ${(error as Error).message.split('\n')[0]}`);
      throw error;
    } finally {
      if (proxyUp)
        await pointPreviewAt(prNumber, null).catch((error) =>
          log.error(`chat de la preview #${prNumber}: la preview no volvió a apuntar a la aplicación`, error),
        );
      await pausePreviewTtl(prNumber, Date.now() - startedAt).catch(() => {});
      await releasePreviewLock(prNumber);
      // The preview catches up with the PR: the changes sent meanwhile, or someone else's.
      launchPreviewWorker({ repo: request.repo, prNumber, action: 'update' });
    }
  });
}

// What the repo's code integration calls a change, for the chat (#611).
async function changeWord(db: Db, repo: string): Promise<{ one: string; the: string }> {
  const words = await repoVocabularies(db, [repo]).catch(() => null);
  const term = words?.[repo]?.change ?? { one: 'cambio', article: 'el' };

  return { one: term.one, the: `${term.article} ${term.one}` };
}

runWorker(`live-edit #${request.prNumber}`, main);
