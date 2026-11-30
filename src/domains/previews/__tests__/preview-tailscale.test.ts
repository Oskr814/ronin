import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:net';

const config = { githubLogin: 'ronin-agent', previewsTailscaleSocket: '', mode: 'team' };
const info = vi.fn();
const exec = vi.fn(async (..._args: unknown[]) => ({ stdout: JSON.stringify({ Self: { DNSName: 'ronin-previews.example.ts.net.' } }), stderr: '' }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: (...a: unknown[]) => info(...a) } }));
vi.mock('@platform/config/config.js', () => ({ config }));
vi.mock('@platform/host/host.js', () => ({ host: () => ({ exec: (...args: unknown[]) => exec(...args) }) }));

const { servePort, tailnetHost, unservePort } = await import('../preview.js');

const SOCKET = '/var/run/tailscale-previews/tailscaled.sock';

beforeEach(() => {
  exec.mockClear();
});

describe("the previews' Tailscale node", () => {
  it('reads the host and publishes through the previews node when it is configured', async () => {
    config.previewsTailscaleSocket = SOCKET;

    const name = await tailnetHost();
    await servePort(20001, 41234);
    await unservePort(20001);

    expect(name).toBe('ronin-previews.example.ts.net');
    expect(exec.mock.calls.map((c) => c.slice(0, 2))).toEqual([
      ['tailscale', [`--socket=${SOCKET}`, 'status', '--json']],
      ['tailscale', [`--socket=${SOCKET}`, 'serve', '--bg', '--https=20001', 'http://127.0.0.1:41234']],
      ['tailscale', [`--socket=${SOCKET}`, 'serve', '--https=20001', 'off']],
    ]);
  });

  it("falls back to the machine's own node without it, and warns once", async () => {
    config.previewsTailscaleSocket = '';
    info.mockClear();

    await tailnetHost();
    await servePort(20002, 41235);

    expect(exec.mock.calls.map((c) => c.slice(0, 2))).toEqual([
      ['tailscale', ['status', '--json']],
      ['tailscale', ['serve', '--bg', '--https=20002', 'http://127.0.0.1:41235']],
    ]);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0][0]).toContain('menos segura');
  });
});

describe('personal mode (#596)', () => {
  it('never goes to Tailscale: it waits for ronin to publish the port, and lets the publisher close it', async () => {
    config.mode = 'personal';
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };

    await servePort(port, 41234);
    await unservePort(port);

    expect(exec).not.toHaveBeenCalled();
    await new Promise((resolve) => server.close(resolve));
    config.mode = 'team';
  });
});
