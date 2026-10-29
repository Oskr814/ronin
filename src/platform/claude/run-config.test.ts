import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'ronin-run-config-'));
const config = vi.hoisted(() => ({ claudeRunsDir: '', claudeSessionsDir: '', agentTaskTimeoutMs: 30 * 60_000 }));
config.claudeRunsDir = join(root, 'runs');
config.claudeSessionsDir = join(root, 'sessions');
vi.mock('../config/config.js', () => ({ config }));
vi.mock('../logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
// chown and chmod as root: recorded, not run (the tests aren't root).
const exec = vi.fn(async (..._args: unknown[]) => ({ stdout: '', stderr: '' }));
vi.mock('../host/host.js', () => ({ host: () => ({ exec: (...args: unknown[]) => exec(...args) }) }));

const { keepRunSessions, makeRunConfigDir, removeRunConfigDir } = await import('./run-config.js');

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
    const dir = await makeRunConfigDir(USER, 'acme');

    expect(dir.startsWith(`${config.claudeRunsDir}/agent-acme-`)).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(exec).toHaveBeenCalledWith('chmod', ['711', config.claudeRunsDir]);
    expect(exec).toHaveBeenCalledWith('chown', ['-R', '1600:1600', dir]);
    expect(await makeRunConfigDir(USER, 'acme')).not.toBe(dir);
  });

  it('copies in the session it resumes, where claude looks for it', async () => {
    write(join(config.claudeSessionsDir, 'acme', SLUG, 's-resume.jsonl'), '{"session":"cortada"}\n');
    write(join(config.claudeSessionsDir, 'acme', SLUG, 's-resume', 'subagents', 'agent-1.jsonl'), '{"worker":1}\n');
    write(join(config.claudeSessionsDir, 'acme', SLUG, 's-otra.jsonl'), '{}\n');

    const dir = await makeRunConfigDir(USER, 'acme', 's-resume');

    expect(readFileSync(join(dir, 'projects', SLUG, 's-resume.jsonl'), 'utf8')).toBe('{"session":"cortada"}\n');
    expect(readFileSync(join(dir, 'projects', SLUG, 's-resume', 'subagents', 'agent-1.jsonl'), 'utf8')).toBe('{"worker":1}\n');
    expect(readdirSync(join(dir, 'projects', SLUG)).sort()).toEqual(['s-resume', 's-resume.jsonl']);
    // Copied while it's still root's, then handed over.
    expect(exec.mock.calls.at(-2)).toEqual(['chown', ['-R', '1600:1600', dir]]);
  });

  it("starts empty when the session isn't kept, or isn't a session id", async () => {
    expect(readdirSync(await makeRunConfigDir(USER, 'acme', 'no-esta'))).toEqual([]);
    expect(readdirSync(await makeRunConfigDir(USER, 'acme', '../../etc/passwd'))).toEqual([]);
  });

  it('clears the ones a dead run left behind, never one that may still be running', async () => {
    const now = Date.now();
    const old = join(config.claudeRunsDir, `agent-acme-${now - 3 * 60 * 60_000}-abc123`);
    const recent = join(config.claudeRunsDir, `agent-acme-${now - 10 * 60_000}-def456`);
    mkdirSync(old, { recursive: true });
    mkdirSync(recent, { recursive: true });

    await makeRunConfigDir(USER, 'acme', undefined, now);

    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
  });
});

describe('keepRunSessions', () => {
  it("takes the directory back, then keeps its sessions' regular files and nothing else", async () => {
    const dir = await makeRunConfigDir(USER, 'acme');
    const project = join(dir, 'projects', SLUG);
    write(join(project, 's1.jsonl'), '{"turn":1}\n');
    write(join(project, 's1', 'subagents', 'agent-a.jsonl'), '{"worker":"a"}\n');
    write(join(project, 'memory', 'MEMORY.md'), 'lo que dejó la corrida');
    write(join(dir, 'settings.json'), '{"hooks":{}}');
    write(join(root, 'secreto'), 'de root');
    symlinkSync(join(root, 'secreto'), join(project, 's2.jsonl'));
    symlinkSync(join(root, 'secreto'), join(project, 's1', 'subagents', 'agent-b.jsonl'));
    exec.mockClear();

    await keepRunSessions(dir, 'acme');

    expect(exec.mock.calls).toEqual([['chown', ['0:0', dir]], ['chmod', ['700', dir]], ['chown', ['-R', '0:0', dir]]]);
    const kept = join(config.claudeSessionsDir, 'acme', SLUG);
    expect(readFileSync(join(kept, 's1.jsonl'), 'utf8')).toBe('{"turn":1}\n');
    expect(readFileSync(join(kept, 's1', 'subagents', 'agent-a.jsonl'), 'utf8')).toBe('{"worker":"a"}\n');
    expect(existsSync(join(kept, 's2.jsonl'))).toBe(false);
    expect(existsSync(join(kept, 's1', 'subagents', 'agent-b.jsonl'))).toBe(false);
    expect(existsSync(join(kept, 'memory'))).toBe(false);
    expect(existsSync(join(config.claudeSessionsDir, 'acme', 'settings.json'))).toBe(false);
  });

  it('lets go of the sessions nobody resumed in a week', async () => {
    const kept = join(config.claudeSessionsDir, 'viejas', SLUG);
    write(join(kept, 'vieja.jsonl'), '{}\n');
    write(join(kept, 'vieja', 'subagents', 'agent-a.jsonl'), '{}\n');
    const weekAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000);
    utimesSync(join(kept, 'vieja.jsonl'), weekAgo, weekAgo);
    const dir = await makeRunConfigDir(USER, 'viejas');
    write(join(dir, 'projects', SLUG, 'nueva.jsonl'), '{}\n');

    await keepRunSessions(dir, 'viejas');

    expect(readdirSync(kept)).toEqual(['nueva.jsonl']);
  });
});

describe('removeRunConfigDir', () => {
  it('deletes the whole of it', async () => {
    const dir = await makeRunConfigDir(USER, 'acme');
    write(join(dir, 'projects', SLUG, 's1.jsonl'), '{}\n');

    await removeRunConfigDir(dir);

    expect(existsSync(dir)).toBe(false);
  });
});
