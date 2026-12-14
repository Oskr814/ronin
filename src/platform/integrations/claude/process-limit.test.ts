import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';

class FakeChildProcess extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
}

let fakeChild: FakeChildProcess;
const spawn = vi.fn((..._args: unknown[]) => fakeChild);
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: (...args: unknown[]) => spawn(...args),
}));
vi.mock('@platform/claude/claude-usage.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/claude/claude-usage.js')>()),
  recordUsageLimitHit: () => Promise.reject(new Error('the quota registry is down')),
}));

const { claudeArgs, spawnClaude } = await import('./process.js');

// A run that hits the limit while its quota can't be written still ends:
// before, the rejected write left it pending forever.
describe('a run on the limit whose quota cannot be written', () => {
  it('still ends on the limit, with the reset its output gives', async () => {
    fakeChild = new FakeChildProcess();
    const run = spawnClaude({ command: 'claude', cwd: '/tmp/wt', args: claudeArgs('prompt'), env: {}, claudeConfigDir: '', label: 'label', timeoutMs: 30_000 });
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());

    fakeChild.stdout.emit('data', Buffer.from("You've hit your weekly limit · resets Oct 27\n"));
    fakeChild.emit('close', 1);
    const outcome = await run;

    expect(outcome).toMatchObject({ kind: 'limit', reset: { window: 'seven_day' } });
  });
});
