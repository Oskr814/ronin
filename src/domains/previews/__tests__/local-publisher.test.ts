import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connect, createServer, type Server } from 'node:net';

// Personal mode's previews (#596): ronin's own process forwards each port of
// the preview range to the one its app listens on.
const error = vi.fn();
vi.mock('@platform/logger.js', () => ({ log: { error: (...a: unknown[]) => error(...a), info: vi.fn() } }));
vi.mock('@platform/config/repos.js', () => ({ loadRepos: async () => [] }));
vi.mock('@platform/agents/repo-context.js', () => ({ withActiveRepo: (_entry: unknown, fn: () => unknown) => fn() }));
const published = vi.fn();
const stopLeftover = vi.fn();
vi.mock('../preview.js', () => ({
  publishedPreviewPorts: () => published(),
  stopLeftoverPreviews: () => stopLeftover(),
}));

const { LocalPublisher, startLocalPublisher } = await import('../local-publisher.js');

const servers: Server[] = [];

// An app that answers every connection with its name.
async function app(name: string): Promise<number> {
  const server = createServer((socket) => socket.end(name));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as { port: number }).port;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// What a browser on the dev's machine gets from the port: the app's answer,
// or null when nothing listens there.
function fetchFrom(port: number): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    let body = '';
    socket.on('data', (chunk) => (body += chunk));
    socket.on('end', () => resolve(body));
    socket.on('error', () => resolve(null));
  });
}

let publisher: InstanceType<typeof LocalPublisher>;

beforeEach(() => {
  error.mockClear();
  published.mockReset();
  stopLeftover.mockReset();
  publisher = new LocalPublisher('127.0.0.1');
});

afterEach(async () => {
  publisher.stop();
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

describe('LocalPublisher', () => {
  it('forwards a port of the range to the app, and follows it to a new local port', async () => {
    const first = await app('primera');
    const second = await app('segunda');
    const port = await freePort();

    await publisher.sync([{ public: port, local: first }]);
    const before = await fetchFrom(port);
    await publisher.sync([{ public: port, local: second }]);
    const after = await fetchFrom(port);

    expect(before).toBe('primera');
    expect(after).toBe('segunda');
    expect(publisher.published).toEqual([{ public: port, local: second }]);
  });

  it('closes the port once no preview names it, and cuts what was open', async () => {
    const hold = createServer(() => {});
    servers.push(hold);
    await new Promise<void>((resolve) => hold.listen(0, '127.0.0.1', resolve));
    const local = (hold.address() as { port: number }).port;
    const port = await freePort();
    await publisher.sync([{ public: port, local }]);
    const open = connect(port, '127.0.0.1');
    // Cut, it may end with a reset instead of a plain close.
    open.on('error', () => {});
    await new Promise((resolve) => open.once('connect', resolve));
    const cut = new Promise((resolve) => open.once('close', resolve));

    await publisher.sync([]);

    await cut;
    expect(await fetchFrom(port)).toBeNull();
    expect(publisher.published).toEqual([]);
  });

  it('leaves a port another program holds, says so once, and takes it when it frees up', async () => {
    const local = await app('la app');
    const other = createServer((socket) => socket.end('otro programa'));
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const port = (other.address() as { port: number }).port;

    await publisher.sync([{ public: port, local }]);
    await publisher.sync([{ public: port, local }]);
    const whileTaken = await fetchFrom(port);
    await new Promise((resolve) => other.close(resolve));
    await publisher.sync([{ public: port, local }]);

    expect(whileTaken).toBe('otro programa');
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain(`puerto ${port}`);
    expect(await fetchFrom(port)).toBe('la app');
  });
});

describe('startLocalPublisher', () => {
  it('takes down the previews the last process left before publishing what the states say', async () => {
    const order: string[] = [];
    const local = await app('la app');
    const port = await freePort();
    stopLeftover.mockImplementation(async () => order.push('bajar las de antes'));
    published.mockImplementation(async () => {
      order.push('leer los estados');
      return [{ public: port, local }];
    });

    const stop = await startLocalPublisher({
      repos: async () => [{ productRepo: 'contoso/contoso', productRepoPath: '/repos/contoso' }],
      listenHost: '127.0.0.1',
      intervalMs: 60_000,
    });
    const answer = await fetchFrom(port);
    stop();

    expect(order).toEqual(['bajar las de antes', 'leer los estados']);
    expect(answer).toBe('la app');
    expect(await fetchFrom(port)).toBeNull();
  });
});
