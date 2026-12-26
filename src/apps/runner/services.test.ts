import { createServer, connect, type AddressInfo, type Server } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { host } from '@platform/host/host.js';
import { forward } from './services.js';

// Another loopback address stands in for the Docker container: macOS only has 127.0.0.1 and ::1.
const ELSEWHERE = process.platform === 'linux' ? '127.0.0.2' : '::1';

const open: Server[] = [];
afterEach(() => open.splice(0).forEach((server) => server.close()));

it("brings a port of the runner's Docker to localhost", async () => {
  const there = createServer((socket) => socket.end('hola'));
  const port = await host().freePort();
  await new Promise<void>((resolve) => there.listen(port, ELSEWHERE, resolve));
  open.push(there, await forward(port, ELSEWHERE));

  const said = await new Promise<string>((resolve, reject) => {
    let text = '';
    connect(port, '127.0.0.1')
      .on('data', (data) => (text += data))
      .on('end', () => resolve(text))
      .on('error', reject);
  });

  expect((there.address() as AddressInfo).address).toBe(ELSEWHERE);
  expect(said).toBe('hola');
});
