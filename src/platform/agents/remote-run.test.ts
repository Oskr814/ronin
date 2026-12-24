import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreparedTask } from './agent-task-types.js';

const at = vi.hoisted(() => ({ config: { remoteRuns: true, githubWebUrl: 'https://github.com' }, kind: 'claude' }));
const runOnRunner = vi.hoisted(() => vi.fn());
vi.mock('../config/config.js', () => ({ config: at.config }));
vi.mock('./repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo', worktreeBaseRef: 'origin/main' }),
}));
vi.mock('./repo-agent.js', () => ({ repoAccount: () => ({ kind: at.kind }), repoAgent: () => ({ projectFiles: ['.claude', 'CLAUDE.md'] }) }));
vi.mock('../runners/remote.js', () => ({ runOnRunner }));
const trees = vi.hoisted(() => ({ applyTree: vi.fn(), packTree: vi.fn() }));
vi.mock('../runners/tree.js', () => trees);
const sessions = vi.hoisted(() => ({ packSession: vi.fn(), unpackSession: vi.fn() }));
vi.mock('../runners/session.js', () => sessions);
const github = vi.hoisted(() => ({ agent: 'lee' as string | null }));
vi.mock('@platform/integrations/github/read-token.js', () => ({ mintReadToken: async () => null }));
vi.mock('@platform/integrations/github/runner-token.js', () => ({ runnerGithubToken: async () => ({ git: 'g', agent: github.agent }) }));
vi.mock('../host/host.js', async (original) => {
  const real = await original<typeof import('../host/host.js')>();
  const exec = async (_: string, args: string[]) => ({
    stdout: ['rev-parse', 'merge-base'].includes(args[0]) ? 'b'.repeat(40) : args[0] === 'config' ? args[1] : '',
    stderr: '',
  });
  return { ...real, host: () => ({ ...real.host(), exec }) };
});

const { remoteFor } = await import('./remote-run.js');

const SHA = 'b'.repeat(40);
let out: string;
let prepared: PreparedTask;
const ctx = () => ({
  record: { runId: 'r1', step: vi.fn() },
  label: 'review-pr #7',
  dir: '/work/pr-7',
  as: null,
  signal: new AbortController().signal,
  tools: null,
  server: null,
});
const launch = { account: 'default', plugins: true, noTools: false, timeoutMs: 1_000 };

beforeEach(async () => {
  out = await mkdtemp(join(tmpdir(), 'ronin-out-'));
  at.config.remoteRuns = true;
  at.kind = 'claude';
  prepared = { branch: 'x', prompt: 'p', checkout: { kind: 'untrusted-pr-head', prNumber: 7, sha: SHA }, sealed: { outputDir: out }, remote: true };
});
afterEach(async () => rm(out, { recursive: true, force: true }));

describe('a run that may go to a runner', () => {
  it('goes with its commit, its files and no path of this machine, and brings back what it left', async () => {
    await writeFile(join(out, 'entrada.txt'), 'datos');
    runOnRunner.mockResolvedValue({
      outcome: { kind: 'succeeded', output: 'listo' },
      files: [{ path: 'findings.json', data: Buffer.from('{}').toString('base64') }],
    });

    const remote = (await remoteFor(prepared, ctx()))!;
    const outcome = await remote({ ...launch, prompt: `en /work/pr-7, salida ${out}/findings.json` }, () => {});

    expect(outcome).toEqual({ kind: 'succeeded', output: 'listo' });
    expect(runOnRunner.mock.calls[0][0]).toMatchObject({
      sha: SHA,
      cloneUrl: 'https://github.com/northwind/shoppingcart.git',
      strip: ['.claude', 'CLAUDE.md'],
      prompt: 'en {{RONIN_CHECKOUT}}, salida {{RONIN_OUTPUT}}/findings.json',
      files: [{ path: 'entrada.txt' }],
    });
    expect(await readFile(join(out, 'findings.json'), 'utf8')).toBe('{}');
  });

  it('writes nothing outside its output directory', async () => {
    runOnRunner.mockResolvedValue({ outcome: { kind: 'succeeded', output: '' }, files: [{ path: '../fuera', data: '' }] });

    const remote = (await remoteFor(prepared, ctx()))!;

    await expect(remote({ ...launch, prompt: 'p' }, () => {})).rejects.toThrow('ruta inválida');
  });

  it('stays here when it is off, changes something, or is not Claude', async () => {
    at.config.remoteRuns = false;
    const off = await remoteFor(prepared, ctx());
    at.config.remoteRuns = true;
    const acts = await remoteFor({ ...prepared, actions: { allowed: ['git.push'] } as never }, ctx());
    const unmarked = await remoteFor({ ...prepared, remote: false }, ctx());
    at.kind = 'codex';
    const codex = await remoteFor(prepared, ctx());

    expect([off, acts, unmarked, codex]).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe('a run with actions', () => {
  const tree = { head: SHA, branch: 'ronin/7/slice-1', bundle: '' };
  const START = { ...tree, bundle: 'antes' };
  const writing = (more: Partial<PreparedTask> = {}): PreparedTask => ({
    branch: 'ronin/7/slice-1',
    prompt: 'p',
    checkout: { kind: 'dir', dir: '/work/x' },
    actions: { push: { mode: 'branch', baseRef: 'origin/main' }, allowed: ['git.push'], threads: [], triggers: [] },
    conversation: { resume: null, dir: '/c', onSession: async () => {} },
    remote: true,
    withoutGithub: async () => 'EL ISSUE',
    ...more,
  });
  const server = { actions: vi.fn(() => [{ name: 'git.push', summary: '', inputSchema: {} }]), call: vi.fn(async () => ({ status: 200, payload: {} })) };
  const work = () => ({ ...ctx(), server: server as never });

  beforeEach(() => {
    vi.resetAllMocks();
    trees.packTree.mockResolvedValue(START);
    server.call.mockResolvedValue({ status: 200, payload: {} });
    github.agent = 'lee';
  });

  it('has its actions done here, on the state it brings, and says no session that is not here', async () => {
    const order: string[] = [];
    trees.applyTree.mockImplementation(async () => void order.push('tree'));
    server.call.mockImplementation(async () => (order.push('call'), { status: 200, payload: {} }));
    runOnRunner.mockImplementation(async (_launch, sink) => {
      await sink.event({ type: 'stats', stats: { sessionId: 's1', numTurns: 2 } });
      await sink.call({ id: 'x', name: 'git.push', input: {}, tree });
      return { outcome: { kind: 'succeeded', output: 'listo' }, files: [], tree };
    });
    const events: unknown[] = [];

    const outcome = await (await remoteFor(writing(), work()))!({ ...launch, prompt: 'p' }, (event) => void events.push(event));

    expect(outcome).toEqual({ kind: 'succeeded', output: 'listo' });
    expect(order).toEqual(['tree', 'call', 'tree']);
    expect(events).toEqual([{ type: 'stats', stats: { sessionId: undefined, numTurns: 2 } }]);
    expect(runOnRunner.mock.calls[0][0]).toMatchObject({
      prompt: 'p',
      sha: SHA,
      work: { start: START, author: { name: 'user.name', email: 'user.email' }, actions: [{ name: 'git.push' }] },
    });
  });

  it('starts over elsewhere, from where it was, when its runner is lost halfway', async () => {
    runOnRunner.mockImplementation(async (_launch, sink) => {
      await sink.call({ id: 'x', name: 'git.push', input: {}, tree });
      await sink.restart();
      return null;
    });

    const outcome = await (await remoteFor(writing(), work()))!({ ...launch, prompt: 'p' }, () => {});

    expect(outcome).toBeNull();
    expect(trees.applyTree).toHaveBeenLastCalledWith('/work/pr-7', START, null);
  });

  it('takes the issue in its prompt when the agent gets no GitHub credential', async () => {
    github.agent = null;
    runOnRunner.mockResolvedValue({ outcome: { kind: 'succeeded', output: '' }, files: [] });

    await (await remoteFor(writing(), work()))!({ ...launch, prompt: 'p' }, () => {});

    expect(runOnRunner.mock.calls[0][0].prompt).toBe('p\n\nEL ISSUE');
  });

  it('goes on there with the session, and brings back the one it ends with', async () => {
    sessions.packSession.mockResolvedValue('antes');
    sessions.unpackSession.mockResolvedValue(true);
    runOnRunner.mockResolvedValue({ outcome: { kind: 'succeeded', output: '' }, files: [], tree, session: { id: 's1', data: 'después' } });
    const events: unknown[] = [];

    await (await remoteFor(writing(), work()))!({ ...launch, prompt: 'p', session: { resume: 's0', dir: '/c' } }, (event) => void events.push(event));

    expect(runOnRunner.mock.calls[0][0].work).toMatchObject({ session: { id: 's0', data: 'antes', fork: false }, keepSession: true });
    expect(runOnRunner.mock.calls[0][0]).not.toHaveProperty('session');
    expect(sessions.unpackSession).toHaveBeenCalledWith('/c', '/work/pr-7', 's1', 'después', null);
    expect(events).toEqual([{ type: 'stats', stats: { sessionId: 's1' } }]);
  });

  it('leaves a session it goes on from a copy of as it was', async () => {
    sessions.packSession.mockResolvedValue('antes');
    runOnRunner.mockResolvedValue({ outcome: { kind: 'succeeded', output: '' }, files: [], session: { id: 's1', data: 'x' } });

    await (await remoteFor(writing(), work()))!({ ...launch, prompt: 'p', session: { resume: 's0', fork: true, dir: '/c' } }, () => {});

    expect(runOnRunner.mock.calls[0][0].work).toMatchObject({ session: { fork: true }, keepSession: false });
    expect(sessions.unpackSession).not.toHaveBeenCalled();
  });

  it('stays here when its session cannot travel, or it needs a GitHub it would not have', async () => {
    sessions.packSession.mockResolvedValue(null);
    const heavy = await (await remoteFor(writing(), work()))!({ ...launch, prompt: 'p', session: { resume: 's0', dir: '/c' } }, () => {});
    github.agent = null;

    const blind = await (await remoteFor(writing({ withoutGithub: undefined }), work()))!({ ...launch, prompt: 'p' }, () => {});

    expect([heavy, blind]).toEqual([null, null]);
    expect(runOnRunner).not.toHaveBeenCalled();
  });
});
