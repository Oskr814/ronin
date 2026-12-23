import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { stopOnAbort } from './stop-child.js';

// A cancelled run's agent (#1192), with real processes: one that goes when
// asked, and one that ignores it.
const started = async (code: string) => {
  const child = spawn(process.execPath, ['-e', `${code}; console.log('up'); setInterval(() => {}, 1000)`], { stdio: ['ignore', 'pipe', 'ignore'] });
  await once(child.stdout, 'data');

  return child;
};

describe('stopOnAbort', () => {
  it('asks the process to go when its run is cancelled', async () => {
    const child = await started('');
    const controller = new AbortController();
    stopOnAbort(child, controller.signal);

    controller.abort();

    const [, signal] = await once(child, 'exit');
    expect(signal).toBe('SIGTERM');
  });

  it("kills one that doesn't go", async () => {
    const child = await started("process.on('SIGTERM', () => {})");
    const controller = new AbortController();
    stopOnAbort(child, controller.signal, 50);

    controller.abort();

    const [, signal] = await once(child, 'exit');
    expect(signal).toBe('SIGKILL');
  });

  it('leaves alone a process whose run ended before', async () => {
    const child = await started('');
    const controller = new AbortController();
    const letGo = stopOnAbort(child, controller.signal);

    letGo();
    controller.abort();

    expect(child.killed).toBe(false);
    child.kill('SIGKILL');
  });
});
