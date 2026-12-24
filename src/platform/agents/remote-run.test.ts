import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PreparedTask } from './agent-task-types.js';

const at = vi.hoisted(() => ({ config: { remoteRuns: true, githubWebUrl: 'https://github.com' }, kind: 'claude' }));
const runOnRunner = vi.hoisted(() => vi.fn());
vi.mock('../config/config.js', () => ({ config: at.config }));
vi.mock('./repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('./repo-agent.js', () => ({ repoAccount: () => ({ kind: at.kind }), repoAgent: () => ({ projectFiles: ['.claude', 'CLAUDE.md'] }) }));
vi.mock('../runners/remote.js', () => ({ runOnRunner }));

const { remoteFor } = await import('./remote-run.js');

const SHA = 'b'.repeat(40);
let out: string;
let prepared: PreparedTask;
const ctx = () => ({ record: { runId: 'r1', step: vi.fn() }, label: 'review-pr #7', dir: '/work/pr-7', as: null, signal: new AbortController().signal });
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
