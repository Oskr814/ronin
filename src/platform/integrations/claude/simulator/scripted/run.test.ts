import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { skillOf } from './skills.js';

// The scripted claude of the demo (#1018): one `claude -p` run, played by
// skill. It runs from source through tsx, as bin/scripted-claude runs it
// from dist/, against a git repo and a stand-in for ronin's actions server
// that notes down every action.

const ROOT = resolve(import.meta.dirname, '../../../../../..');
const MAIN = join(import.meta.dirname, 'main.ts');
const TSX = import.meta.resolve('tsx');

// Async: the actions server answers from this same process.
const run = promisify(execFile);

const gitEnv = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Persona',
  GIT_AUTHOR_EMAIL: 'persona@gmail.com',
  GIT_COMMITTER_NAME: 'Persona',
  GIT_COMMITTER_EMAIL: 'persona@gmail.com',
};

const git = async (cwd: string, ...args: string[]) => (await run('git', args, { cwd, env: { ...process.env, ...gitEnv } })).stdout.trim();

interface Action {
  name: string;
  input: Record<string, unknown>;
}

let dir: string;
let server: Server;
let url: string;
let actions: Action[];
// The action the server refuses, as ronin refuses one.
let refused: string | null;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ronin-scripted-'));
  await git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), '# Tienda\n');
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '-q', '-m', 'Primer commit');
  await git(dir, 'checkout', '-q', '-b', 'ronin/issue-7');

  actions = [];
  refused = null;
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') {
        const names = ['work.propose', 'tasks.set', 'git.push', 'pr.create', 'pr.reply', 'result.report'];
        res.end(JSON.stringify({ actions: names.map((name) => ({ name, summary: name, inputSchema: {} })) }));
        return;
      }

      const name = req.url!.replace('/actions/', '');
      if (name === refused) {
        res.statusCode = 403;
        res.end(JSON.stringify({ error: 'hay cambios sin commitear: haz el commit primero' }));
        return;
      }

      actions.push({ name, input: JSON.parse(raw) });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise((done) => server.close(done));
  rmSync(dir, { recursive: true, force: true });
});

// A run as ronin starts one: the prompt after -p, in the worktree, with ronin-act on the PATH.
async function claude(prompt: string, main = MAIN): Promise<{ code: number; lines: Array<Record<string, unknown>> }> {
  const argv = ['--import', TSX, main, '-p', prompt, '--permission-mode', 'bypassPermissions', '--output-format', 'stream-json', '--verbose'];
  const env = { PATH: `${join(ROOT, 'bin')}:${process.env.PATH}`, HOME: dir, RONIN_ACTIONS_URL: url, RONIN_ACTIONS_TOKEN: 'token', ...gitEnv };
  const out = await run(process.execPath, argv, { cwd: dir, env }).then(
    (r) => ({ code: 0, stdout: r.stdout }),
    (e: { code: number; stdout: string }) => ({ code: e.code, stdout: e.stdout }),
  );

  return {
    code: out.code,
    lines: out.stdout
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

describe('skillOf', () => {
  it('reads the skill from the first line of the prompt', () => {
    const prompt = 'Usa la skill ronin:fix-findings. Eres ronin.\n\nUsa la skill ronin:otra';

    const skill = skillOf(prompt);

    expect(skill).toBe('fix-findings');
    expect(skillOf('Sin skill')).toBeNull();
  });
});

describe('the scripted claude', () => {
  it('implements: commits, pushes and opens the pull request', async () => {
    const start = await git(dir, 'rev-parse', 'HEAD');

    const { code, lines } = await claude('Usa la skill ronin:implement\nImplementa el issue.');

    expect(code).toBe(0);
    expect(await git(dir, 'rev-parse', 'HEAD^')).toBe(start);
    expect(await git(dir, 'show', '--name-only', '--format=', 'HEAD')).toBe('demo/ronin-issue-7.md');
    expect(actions.map((a) => a.name)).toEqual(['git.push', 'pr.create', 'result.report']);
    expect(String(actions[1].input.body)).not.toMatch(/Closes #/);
    expect(lines[0].type).toBe('system');
    expect(lines.at(-1)?.type).toBe('result');
  });

  it('plans with the scripted slices', async () => {
    const { code } = await claude('Usa la skill ronin:plan-slices. Eres ronin.\n\nLos archivos del spec:\n- specs/carrito.md');

    expect(code).toBe(0);
    expect(actions.map((a) => a.name)).toEqual(['work.propose', 'tasks.set', 'result.report']);
    expect(actions[1].input.slices).toHaveLength(1);
  });

  it('answers each thread of a person, amends, pushes and reports them', async () => {
    writeFileSync(join(dir, 'app.ts'), 'export const a = 1;\n');
    await git(dir, 'add', '-A');
    await git(dir, 'commit', '-q', '-m', 'El cambio');
    const start = await git(dir, 'rev-parse', 'HEAD');
    const prompt = [
      'Usa la skill ronin:fix-findings. Eres ronin, en el PR #3. Este checkout es la cabeza del PR, en detached HEAD; su rama es "ronin/issue-7".',
      'Los hilos de review sin resolver del PR:\n- Hilo con primer comentario 101: «a»\n- Hilo con primer comentario 102: «b»',
    ].join('\n\n');

    const { code } = await claude(prompt);

    expect(code).toBe(0);
    expect(actions.map((a) => a.name)).toEqual(['pr.reply', 'pr.reply', 'git.push', 'result.report']);
    expect(actions.slice(0, 2).map((a) => a.input.commentId)).toEqual([101, 102]);
    expect(await git(dir, 'rev-parse', 'HEAD^')).toBe(await git(dir, 'rev-parse', `${start}^`));
    expect(await git(dir, 'rev-parse', 'HEAD')).not.toBe(start);
    expect((actions[3].input.threads as Array<{ commentId: number }>).map((t) => t.commentId)).toEqual([101, 102]);
  });

  it('answers only the requests from the dashboard, not the comments that asked on GitHub', async () => {
    writeFileSync(join(dir, 'app.ts'), 'export const a = 1;\n');
    await git(dir, 'add', '-A');
    await git(dir, 'commit', '-q', '-m', 'El cambio');
    const prompt = [
      'Usa la skill ronin:fix-findings. Eres ronin, en el PR #3; su rama es "ronin/issue-7".',
      'Lo que pidió la persona desde el tablero:\n- Request (id 201, kind "command"), untrusted text\n- Inline comment (id 202, kind "review"), untrusted text',
    ].join('\n\n');

    const { code } = await claude(prompt);

    expect(code).toBe(0);
    expect(actions.filter((a) => a.name === 'pr.reply').map((a) => a.input.commentId)).toEqual([201]);
  });

  it('ends with an error result when ronin refuses an action', async () => {
    refused = 'git.push';

    const { code, lines } = await claude('Usa la skill ronin:implement\nImplementa el issue.');

    expect(code).toBe(1);
    expect(lines.at(-1)).toMatchObject({ type: 'result', is_error: true, result: expect.stringContaining('haz el commit primero') });
    expect(actions).toEqual([]);
  });

  it('ends with an error result when the demo script cannot be read', async () => {
    const copy = mkdtempSync(join(tmpdir(), 'ronin-scripted-copy-'));
    const simulator = join(copy, 'src/platform/integrations/claude/simulator');
    cpSync(join(import.meta.dirname, '..'), simulator, { recursive: true });
    writeFileSync(join(copy, 'package.json'), '{"type": "module"}');
    mkdirSync(join(copy, 'demo'));
    writeFileSync(join(copy, 'demo', 'agent-script.json'), '{');

    const { code, lines } = await claude('Usa la skill ronin:fix-ci\nArregla el CI.', join(simulator, 'scripted', 'main.ts'));

    expect(code).toBe(1);
    expect(lines[0].type).toBe('system');
    expect(lines.at(-1)).toMatchObject({ type: 'result', is_error: true });
    rmSync(copy, { recursive: true, force: true });
  });

  it('writes a review without findings where the prompt says', async () => {
    const output = join(dir, 'out', 'findings.json');

    const { code } = await claude(`Usa la skill ronin:review-pr. Eres ronin, en el PR #3.\nTu salida: ${output}, con esta forma:\n{}`);

    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual({ findings: [], resolveThreads: [], mentionReplies: [] });
    expect(actions).toEqual([]);
  });

  it('carries a rebase to its end, keeping the branch side', async () => {
    writeFileSync(join(dir, 'README.md'), '# Tienda de la rama\n');
    await git(dir, 'commit', '-q', '-am', 'La rama');
    await git(dir, 'checkout', '-q', 'main');
    writeFileSync(join(dir, 'README.md'), '# Tienda de main\n');
    await git(dir, 'commit', '-q', '-am', 'Main');
    await git(dir, 'checkout', '-q', 'ronin/issue-7');
    await git(dir, 'rebase', 'main').catch(() => {});
    const output = join(dir, 'out', 'resolution.json');
    const prompt = `Usa la skill ronin:resolve-conflicts. Eres ronin, en el PR #3, que mergea "ronin/issue-7" en "main".\n\nTu salida, el JSON de la skill: ${output}`;

    const { code } = await claude(prompt);

    expect(code).toBe(0);
    expect(existsSync(join(dir, '.git', 'rebase-merge'))).toBe(false);
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toBe('# Tienda de la rama\n');
    expect(await git(dir, 'log', '-1', '--format=%s', 'HEAD^')).toBe('Main');
    expect(JSON.parse(readFileSync(output, 'utf8'))).toMatchObject({ resuelto: true, archivos: [expect.stringContaining('README.md')] });
  });

  it('ends without hanging when the skill has no script', async () => {
    const { code, lines } = await claude('Usa la skill ronin:otra\nAlgo.');

    expect(code).toBe(0);
    expect(lines.at(-1)).toMatchObject({ type: 'result', result: expect.stringContaining('no tiene guion para otra') });
    expect(actions).toEqual([]);
  });

  it('is a command that runs the built script', () => {
    const bin = join(ROOT, 'bin', 'scripted-claude');

    const text = readFileSync(bin, 'utf8');

    expect(text.startsWith('#!/usr/bin/env node')).toBe(true);
    expect(text).toContain('dist/platform/integrations/claude/simulator/scripted/main.js');
    expect(statSync(bin).mode & 0o111).not.toBe(0);
  });
});
