// The chat over a preview's own process (#752): the proxy in front of the
// preview's app (proxy.ts) and the chat itself (relay.ts). Since #898, part
// 6b, it has no agent nor checkout of its own: what's asked goes to the
// PR's companion, which makes each change in the PR's workshop, the one the
// preview runs from. Since part 6c it lives as long as the preview is up:
// launch.ts starts it, and it ends when the preview pauses or goes. It
// holds no lock: the preview moves to new commits under it, and when it's
// brought up again from scratch, the proxy follows the app and points the
// preview at itself again. worker.ts starts it as an app's process, so the
// runner's drain doesn't wait for it: like the preview's dev servers, it
// goes with the runner, and the sweep starts it again.
import type { AddressInfo } from 'node:net';
import { config } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import { repoVocabularies } from '@platform/integrations/registry/repo-vocabulary.js';
import { getPrHead } from '@platform/github/github.js';
import { log } from '@platform/logger.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { keepPreviewUp, pointPreviewAt, readPreviewOf } from '@domains/previews/preview.js';
import type { LiveDaemonRequest } from './types.js';
import { createLiveProxy } from './proxy.js';
import { ChatRelay } from './relay.js';
import { beatSession, getSession, updateSession, useToken } from './store.js';

const request = workerRequest<LiveDaemonRequest>();

// How often it says it's alive (launch.ts's CHAT_STALE_MS is three of
// these), looks at the preview, and at most renews its TTL.
const BEAT_MS = 60_000;
const WATCH_MS = 10_000;
const KEEP_UP_MS = 60_000;

async function main(): Promise<void> {
  const db = getDb();
  const row = await getSession(db, request.session);
  if (!row || row.status !== 'starting') throw new Error(`el chat ${request.session} no está por arrancar`);

  const fail = async (why: string) => {
    log.info(`chat de la preview #${request.prNumber}: no arranca, ${why}`);
    await updateSession(db, request.session, { status: 'closed', outcome: 'failed', error: why, pid: null });
  };

  await withProductRepo(request.repo, async () => {
    const prNumber = request.prNumber;
    let port: number | null = null;
    try {
      const state = await readPreviewOf(prNumber);
      const first = state?.published?.[0];
      if (state?.status !== 'up' || !first) {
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
        branch: pr.headRefName,
        head: pr.headRefOid,
        lastCommit: { subject: pr.title, author: '' },
        change: await changeWord(db, request.repo),
        filesUrl: config.dashboard.url ? `${config.dashboard.url.replace(/\/$/, '')}/${request.repo}/pull/${prNumber}?tab=files` : null,
        db,
      });
      await chat.start();

      // Where the app listens: a preview brought up again from scratch may move.
      let app = first.local;
      let keptUpAt = 0;
      const proxy = createLiveProxy({
        target: () => app,
        session: chat,
        enter: (token) => useToken(db, request.session, token),
        touch: () => {
          if (Date.now() - keptUpAt < KEEP_UP_MS) return;
          keptUpAt = Date.now();
          void keepPreviewUp(prNumber).catch(() => {});
        },
      });
      await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
      port = (proxy.address() as AddressInfo).port;
      await pointPreviewAt(prNumber, port);
      await updateSession(db, request.session, {
        status: 'open',
        baseSha: pr.headRefOid,
        headRef: pr.headRefName,
        appName: state.appName,
        previewUrl: state.url,
        pid: process.pid,
      });
      log.info(`chat de la preview #${prNumber}: arriba en ${state.url} (proxy en ${port})`);

      const beat = setInterval(() => void beatSession(db, request.session).catch(() => {}), BEAT_MS);
      const gone = new Promise<string>((resolve) => {
        const watch = setInterval(() => {
          void (async () => {
            const now = await readPreviewOf(prNumber);
            if (now?.status !== 'up') {
              clearInterval(watch);
              resolve(now?.status === 'paused' ? 'La preview se pausó: el chat vuelve con ella.' : 'La preview se bajó.');
              return;
            }
            const main = now.published?.[0];
            if (!main || now.updating) return;
            app = main.local;
            // Brought up again from scratch, its URL points at the app: back to the proxy.
            if (now.liveProxy !== port) await pointPreviewAt(prNumber, port);
          })().catch((error) => log.error(`chat de la preview #${prNumber}: no se pudo mirar la preview`, error));
        }, WATCH_MS);
      });
      const signal = new Promise<string>((resolve) => {
        process.once('SIGTERM', () => resolve('El chat se detuvo; vuelve en unos minutos.'));
        process.once('SIGINT', () => resolve('El chat se detuvo; vuelve en unos minutos.'));
      });
      const why = await Promise.race([gone, signal]);
      clearInterval(beat);
      chat.end(why);
      await updateSession(db, request.session, { status: 'closed', outcome: 'empty', pid: null, error: why });
      // Its last events reach the chat before the proxy goes.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      proxy.close();
      proxy.closeAllConnections();
      log.info(`chat de la preview #${prNumber}: se fue (${why})`);
    } catch (error) {
      await fail(`no se pudo abrir: ${(error as Error).message.split('\n')[0]}`);
      throw error;
    } finally {
      // Still up: its URL points at the app again.
      const now = await readPreviewOf(prNumber).catch(() => null);
      if (port !== null && now?.status === 'up' && now.liveProxy === port)
        await pointPreviewAt(prNumber, null).catch((error) =>
          log.error(`chat de la preview #${prNumber}: la preview no volvió a apuntar a la aplicación`, error),
        );
    }
  });
}

// What the repo's code integration calls a change, for the chat (#611).
async function changeWord(db: Db, repo: string): Promise<{ one: string; the: string }> {
  const words = await repoVocabularies(db, [repo]).catch(() => null);
  const term = words?.[repo]?.change ?? { one: 'cambio', article: 'el' };

  return { one: term.one, the: `${term.article} ${term.one}` };
}

runWorker(`chat de la preview #${request.prNumber}`, main);
