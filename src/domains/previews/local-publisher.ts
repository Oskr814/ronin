import { connect, createServer, type Server, type Socket } from 'node:net';
import { loadRepos } from '@platform/config/repos.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { publishedPreviewPorts, stopLeftoverPreviews, type PreviewPublication } from './preview.js';

// How a preview is published in personal mode (#596), in place of
// `tailscale serve`: a TCP proxy in ronin's own process, from a port of the
// preview range to the one the app listens on in loopback. compose.local.yml
// publishes that range on the dev's 127.0.0.1 only.
//
// The worker that brings a preview up ends once it's up, so it can't hold
// the proxy: it writes the ports in the preview's state (preview.ts), and
// this process opens and closes its listeners to match what the states say,
// every second (servePort waits for it). A listener for a preview that went
// down closes, and the connections it had are cut.

export const LOCAL_PUBLISH_INTERVAL_MS = 1_000;

interface Listener {
  server: Server;
  local: number;
  sockets: Set<Socket>;
}

export class LocalPublisher {
  private readonly listeners = new Map<number, Listener>();
  // A port that couldn't be opened (taken by something else of the dev's):
  // logged once per reason, and tried again on the next pass.
  private readonly failed = new Map<number, string>();

  constructor(private readonly listenHost = '0.0.0.0') {}

  // The ports open now, each with the local one it forwards to.
  get published(): PreviewPublication[] {
    return [...this.listeners].map(([port, l]) => ({ public: port, local: l.local }));
  }

  // Brings the listeners to `wanted`: opens the missing ones, closes the
  // ones no preview has anymore, and points an open one at its new local
  // port if a preview took it over.
  async sync(wanted: PreviewPublication[]): Promise<void> {
    const want = new Map(wanted.map((p) => [p.public, p.local]));
    for (const port of [...this.listeners.keys()]) if (!want.has(port)) this.close(port);
    for (const port of [...this.failed.keys()]) if (!want.has(port)) this.failed.delete(port);

    for (const [port, local] of want) {
      const open = this.listeners.get(port);
      if (open) open.local = local;
      else await this.open(port, local);
    }
  }

  stop(): void {
    for (const port of [...this.listeners.keys()]) this.close(port);
  }

  private open(port: number, local: number): Promise<void> {
    const listener: Listener = { server: createServer(), local, sockets: new Set() };
    listener.server.on('connection', (client) => this.forward(listener, client));

    return new Promise((resolve) => {
      listener.server.once('error', (error) => {
        const reason = (error as NodeJS.ErrnoException).code ?? error.message;
        if (this.failed.get(port) !== reason) log.error(`preview: no se pudo abrir el puerto ${port} en este equipo (${reason})`);
        this.failed.set(port, reason);
        resolve();
      });
      listener.server.listen(port, this.listenHost, () => {
        this.failed.delete(port);
        this.listeners.set(port, listener);
        log.info(`preview: publicada en el puerto ${port} de este equipo (hacia el ${local})`);
        resolve();
      });
    });
  }

  private forward(listener: Listener, client: Socket): void {
    const app = connect(listener.local, '127.0.0.1');
    listener.sockets.add(client).add(app);
    const end = () => {
      client.destroy();
      app.destroy();
      listener.sockets.delete(client);
      listener.sockets.delete(app);
    };
    client.on('error', end).on('close', end);
    app.on('error', end).on('close', end);
    client.pipe(app).pipe(client);
  }

  private close(port: number): void {
    const listener = this.listeners.get(port);
    if (!listener) return;
    this.listeners.delete(port);
    listener.server.close();
    for (const socket of listener.sockets) socket.destroy();
    log.info(`preview: el puerto ${port} de este equipo se cerró`);
  }
}

// What every repo's previews publish, read from their states.
async function wantedPorts(repos: () => Promise<RepoEntry[]>): Promise<PreviewPublication[]> {
  const all: PreviewPublication[] = [];
  for (const entry of await repos()) all.push(...(await withActiveRepo(entry, publishedPreviewPorts)));
  return all;
}

// At boot, in personal mode: the previews the last process left are down
// (their apps ran in the container that stopped), so they go first; then the
// publisher follows the states. Returns what stops it.
export async function startLocalPublisher(opts: { repos?: () => Promise<RepoEntry[]>; intervalMs?: number; listenHost?: string } = {}): Promise<() => void> {
  const repos = opts.repos ?? loadRepos;
  for (const entry of await repos().catch(() => [])) {
    await withActiveRepo(entry, stopLeftoverPreviews).catch((error) =>
      log.error(`previews: no se pudieron bajar las que quedaron de antes en ${entry.productRepo}`, error),
    );
  }

  const publisher = new LocalPublisher(opts.listenHost);
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const pass = async () => {
    try {
      await publisher.sync(await wantedPorts(repos));
    } catch (error) {
      log.error('previews: no se pudieron leer las que están arriba', error);
    }
    if (!stopped) timer = setTimeout(() => void pass(), opts.intervalMs ?? LOCAL_PUBLISH_INTERVAL_MS);
  };
  await pass();

  return () => {
    stopped = true;
    clearTimeout(timer);
    publisher.stop();
  };
}
