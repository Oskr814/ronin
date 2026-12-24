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
const trees = vi.hoisted(() => ({ applyTree: vi.fn(), restoreTree: vi.fn() }));
vi.mock('../runners/tree.js', () => trees);
const github = vi.hoisted(() => ({ agent: 'lee' as string | null }));
vi.mock('@platform/integrations/github/read-token.js', () => ({ mintReadToken: async () => null }));
vi.mock('@platform/integrations/github/runner-token.js', () => ({ runnerGithubToken: async () => ({ git: 'g', agent: github.agent }) }));
vi.mock('../host/host.js', async (original) => {
  const real = await original<typeof import('../host/host.js')>();
  const exec = async (_: string, args: string[]) => ({ stdout: args[0] === 'rev-parse' ? 'b'.repeat(40) : args[0] === 'config' ? args[1] : '', stderr: '' });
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

describe('a run that writes code', () => {
  const tree = { head: SHA, branch: 'ronin/7/slice-1', bundle: '' };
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
  const server = { actions: () => [{ name: 'git.push', summary: '', inputSchema: {} }], call: vi.fn(async () => ({ status: 200, payload: {} })) };
  const work = () => ({ ...ctx(), server: server as never });

  beforeEach(() => {
    vi.clearAllMocks();
    github.agent = 'lee';
  });

  it('has its actions done here, on the state it brings, and keeps no session', async () => {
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
      work: { branch: 'ronin/7/slice-1', author: { name: 'user.name', email: 'user.email' }, actions: [{ name: 'git.push' }] },
    });
  });

  it('starts over here, from its commit, when its runner is lost halfway', async () => {
    runOnRunner.mockImplementation(async (_launch, sink) => {
      await sink.call({ id: 'x', name: 'git.push', input: {}, tree });
      await sink.restart();
      return null;
    });

    const outcome = await (await remoteFor(writing(), work()))!({ ...launch, prompt: 'p' }, () => {});

    expect(outcome).toBeNull();
    expect(trees.restoreTree).toHaveBeenCalledWith('/work/pr-7', SHA, 'ronin/7/slice-1', null);
  });

  it('takes the issue in its prompt when the agent gets no GitHub credential', async () => {
    github.agent = null;
    runOnRunner.mockResolvedValue({ outcome: { kind: 'succeeded', output: '' }, files: [] });

    await (await remoteFor(writing(), work()))!({ ...launch, prompt: 'p' }, () => {});

    expect(runOnRunner.mock.calls[0][0].prompt).toBe('p\n\nEL ISSUE');
  });

  it('stays here to go on with a session or with what a cut run left', async () => {
    const kept = { dir: '/c', onSession: async () => {} };

    const resumed = await remoteFor(writing({ conversation: { ...kept, resume: 's0' } }), work());
    const interrupted = await remoteFor(writing({ conversation: { ...kept, resume: null, interrupted: true } }), work());
    const amend = await remoteFor(writing({ actions: { push: { mode: 'amend' }, allowed: ['git.push'], threads: [], triggers: [] } }), work());

    expect([resumed, interrupted, amend]).toEqual([undefined, undefined, undefined]);
  });
});
