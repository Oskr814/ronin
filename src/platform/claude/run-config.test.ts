import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'ronin-run-config-'));
const config = vi.hoisted(() => ({ claudeRunsDir: '', agentTaskTimeoutMs: 30 * 60_000 }));
config.claudeRunsDir = join(root, 'runs');
vi.mock('../config/config.js', () => ({ config }));
vi.mock('../logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
// chown and chmod as root: recorded, not run (the tests aren't root).
const exec = vi.fn(async (..._args: unknown[]) => ({ stdout: '', stderr: '' }));
vi.mock('../host/host.js', () => ({ host: () => ({ exec: (...args: unknown[]) => exec(...args) }) }));

const { makeRunConfigDir, removeRunConfigDir } = await import('./run-config.js');

const USER = { name: 'agent-acme', uid: 1600, gid: 1600, home: '/home/agent-acme' };
const SLUG = '-repos-acme-tienda-repo';
const write = (path: string, text: string) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
};

beforeEach(() => {
  exec.mockClear();
});

describe('makeRunConfigDir', () => {
  it("makes an empty one for the run, its user's alone, in a directory only root lists", async () => {
    const dir = await makeRunConfigDir(USER);

    expect(dir.startsWith(`${config.claudeRunsDir}/agent-acme-`)).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(exec).toHaveBeenCalledWith('chmod', ['711', config.claudeRunsDir]);
    expect(exec).toHaveBeenCalledWith('chown', ['-R', '1600:1600', dir]);
    expect(await makeRunConfigDir(USER)).not.toBe(dir);
  });

  it('clears the ones a dead run left behind, never one that may still be running', async () => {
    const now = Date.now();
    const old = join(config.claudeRunsDir, `agent-acme-${now - 3 * 60 * 60_000}-abc123`);
    const recent = join(config.claudeRunsDir, `agent-acme-${now - 10 * 60_000}-def456`);
    mkdirSync(old, { recursive: true });
    mkdirSync(recent, { recursive: true });

    await makeRunConfigDir(USER, now);

    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
  });
});

describe('removeRunConfigDir', () => {
  it('deletes the whole of it', async () => {
    const dir = await makeRunConfigDir(USER);
    write(join(dir, 'projects', SLUG, 's1.jsonl'), '{}\n');

    await removeRunConfigDir(dir);

    expect(existsSync(dir)).toBe(false);
  });
});
