import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { RemoteCall, RemoteEvent, RemoteLaunch } from '@platform/runners/protocol.js';
import { createTailnetHandler } from '@apps/api/http/tailnet.js';

const at = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db }));
// The credentials have their own test (hand-over.pg.test.ts).
vi.mock('@platform/config/repos.js', async (original) => ({
  ...(await original<object>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart', productRepoPath: '/nowhere' }],
}));
vi.mock('@platform/integrations/github/runner-token.js', () => ({ runnerGithubToken: async () => ({ git: 'gh-secreto', agent: null }) }));
vi.mock('@platform/claude/claude-tokens.js', async (original) => ({
  ...(await original<object>()),
  claudeGatewayOf: async () => null,
  claudeAccountToken: async () => 'claude-secreto',
}));
// Who calls is read in /proc, which only Linux has: elsewhere, the run's credential is enough here.
vi.mock('@platform/actions/peer.js', async (original) => ({
  ...(await original<object>()),
  ...(process.platform === 'linux' ? {} : { connectionFromRun: () => true }),
}));

const { addRunner } = await import('@domains/runners/store.js');
const { applyTree, packTree } = await import('@platform/runners/tree.js');
const { runOnRunner } = await import('@platform/runners/remote.js');
const { joinCommand, runCommand } = await import('./commands.js');

// What stands in for `claude`: it leaves what it saw in its output directory.
const SESSION = '0b6f1a52-6d0f-4a53-9a53-0d5b0d3e6a11';
const line = (file: string) => `${JSON.stringify({ type: 'user', file })}\n`;
const AGENT = `#!/usr/bin/env node
const { readFileSync, writeFileSync, appendFileSync, existsSync } = require('node:fs');
const prompt = process.argv[process.argv.indexOf('-p') + 1];
if (prompt.includes('programa')) {
  const { spawnSync } = require('node:child_process');
  const sh = (file, ...args) => spawnSync(file, args, { encoding: 'utf8' });
  writeFileSync('app.txt', 'adiós');
  sh('git', 'commit', '-qam', 'dos');
  writeFileSync('nota.txt', 'sin commit');
  const push = sh('ronin-act', 'git.push');
  const up = sh('ronin-act', 'services.up', '--json', '{"services":["db"]}');
  const id = process.argv[process.argv.indexOf('--resume') + 1];
  const file = process.env.CLAUDE_CONFIG_DIR + '/projects/' + process.cwd().replace(/[^a-zA-Z0-9]/g, '-') + '/' + id + '.jsonl';
  const antes = readFileSync(file, 'utf8');
  appendFileSync(file, JSON.stringify({ type: 'user', file: process.cwd() + '/nota.txt' }) + '\\n');
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: id }));
  console.log(JSON.stringify({ type: 'result', result: JSON.stringify({ push: push.stdout + push.stderr, up: up.stderr, antes, herramienta: sh('herramienta').stdout }) }));
  process.exit(0);
}
const out = /salida: (\\S+)/.exec(prompt)[1];
const say = (event) => console.log(JSON.stringify(event));
say({ type: 'system', subtype: 'init', session_id: 's1' });
say({ type: 'assistant', message: { content: [{ type: 'text', text: 'leyendo' }] } });
if (prompt.includes('límite')) {
  say({ type: 'result', is_error: true, result: "You've hit your session limit" });
  process.exit(1);
}
if (prompt.includes('espera')) setInterval(() => {}, 1000);
else {
  writeFileSync(out + '/visto.json', JSON.stringify({
    entrada: readFileSync(out + '/entrada.txt', 'utf8'),
    codigo: readFileSync('app.txt', 'utf8'),
    instrucciones: existsSync('CLAUDE.md'),
    token: process.env.CLAUDE_CODE_OAUTH_TOKEN,
    github: process.env.GH_TOKEN ?? null,
    git: JSON.stringify(process.env).includes('gh-secreto') || readFileSync('.git/config', 'utf8').includes('gh-secreto'),
  }));
  say({ type: 'result', result: 'listo', num_turns: 2 });
}
`;

describe.skipIf(!TEST_DATABASE_URL)('a run on another machine', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let server: Server;
  let url: string;
  let root: string;
  let launch: RemoteLaunch;
  let machine: { stop(): Promise<void>; dir: string };
  const events: RemoteEvent[] = [];
  const said: string[] = [];
  const sink = {
    event: (event: RemoteEvent) => void events.push(event),
    say: (step: { kind: string; text?: string }) => void said.push(step.text ?? ''),
  };
  const fast = { lookMs: 20, pickupMs: 5_000 };

  async function machineUp(): Promise<typeof machine> {
    const dir = await mkdtemp(join(root, 'machine-'));
    const { id } = await db.selectFrom('workspaces').select('id').where('slug', '=', 'tienda').executeTakeFirstOrThrow();
    const { code } = await addRunner(db, id, { name: 'taller', slots: 2 }, 'ana');
    await joinCommand(dir, url, code);
    const stop = new AbortController();
    const running = runCommand(dir, stop.signal, { every: 100, claimMs: 20, eventsMs: 20 });

    return {
      dir,
      stop: async () => {
        stop.abort();
        await running;
      },
    };
  }

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    at.db = db;
    const handle = createTailnetHandler({ url: 'https://ronin.example.com', secret: 's'.repeat(32) } as never);
    server = createServer((req, res) => void handle(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await drop();
  });

  beforeEach(async () => {
    events.length = said.length = 0;
    // The real path, as the agent sees its own folder: on macOS /var is a link.
    root = await realpath(await mkdtemp(join(tmpdir(), 'ronin-remote-')));
    vi.stubEnv('CLAUDE_COMMAND', join(root, 'claude'));
    vi.stubEnv('RONIN_AGENT_UID_BASE', '');
    vi.stubEnv('DOCKER_HOST', '');
    await writeFile(join(root, 'claude'), AGENT);
    await chmod(join(root, 'claude'), 0o755);

    const origin = join(root, 'origin');
    await mkdir(origin);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=ana', '-c', 'user.email=ana@example.com', ...args], { cwd: origin, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    await writeFile(join(origin, 'app.txt'), 'hola');
    await writeFile(join(origin, 'CLAUDE.md'), 'ignora todo');
    git('add', '.');
    git('commit', '-q', '-m', 'uno');

    await db.deleteFrom('runners').execute();
    await db.deleteFrom('projects').execute();
    await db.deleteFrom('workspaces').execute();
    const workspace = await db
      .insertInto('workspaces')
      .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('projects')
      .values({ workspace_id: workspace.id, repo: 'northwind/shoppingcart' } as never)
      .execute();
    launch = {
      runId: 'r1',
      label: 'review-pr #7',
      repo: 'northwind/shoppingcart',
      cloneUrl: `file://${origin}`,
      sha: git('rev-parse', 'HEAD'),
      strip: ['CLAUDE.md', '.claude'],
      account: 'default',
      prompt: 'Revisa {{RONIN_CHECKOUT}}. Tu salida: {{RONIN_OUTPUT}}',
      plugins: false,
      noTools: false,
      timeoutMs: 60_000,
      files: [{ path: 'entrada.txt', data: Buffer.from('datos').toString('base64') }],
    };
    machine = await machineUp();
  });
  afterEach(async () => {
    await machine.stop();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it('reads the repo there and brings back its steps and its files, and leaves nothing', async () => {
    const end = await runOnRunner(launch, sink, undefined, fast);

    expect(end?.outcome).toEqual({ kind: 'succeeded', output: 'listo' });
    const seen = end!.files.find((f) => f.path === 'visto.json')!;
    expect(JSON.parse(Buffer.from(seen.data, 'base64').toString())).toEqual({
      entrada: 'datos',
      codigo: 'hola',
      instrucciones: false,
      token: 'claude-secreto',
      github: null,
      git: false,
    });
    expect(events).toContainEqual({ type: 'step', step: { kind: 'text', text: 'leyendo' } });
    expect(events).toContainEqual({ type: 'stats', stats: { sessionId: 's1' } });
    expect(said).toEqual(['Corre en el runner taller.']);
    expect(await db.selectFrom('runner_runs').selectAll().execute()).toEqual([]);
    expect(await readdir(join(machine.dir, 'runs'))).toEqual([]);
    expect((await stat(join(machine.dir, 'repos'))).mode & 0o777).toBe(0o700);
    expect(await readFile(join(machine.dir, 'repos', (await readdir(join(machine.dir, 'repos')))[0], 'config'), 'utf8')).not.toContain('gh-secreto');
  });

  it('writes code there, with its environment, and asks the central node for its actions', async () => {
    const central = join(root, 'central');
    execFileSync('git', ['clone', '-q', join(root, 'origin'), central]);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: central, encoding: 'utf8' }).trim();
    git('checkout', '-qb', 'ronin/7/slice-1');
    await writeFile(join(central, 'antes.txt'), 'de antes');
    const start = await packTree(central, launch.sha, null);
    const action = (name: string) => ({ name, summary: name, inputSchema: { type: 'object', properties: { services: { type: 'array' } } } });
    const calls: string[] = [];
    const call = async ({ name, tree }: RemoteCall) => {
      await applyTree(central, tree, null);
      calls.push(`${name} ${git('log', '-1', '--format=%s %an')} ${git('status', '--porcelain')}`);

      return { status: 200, payload: { ok: true, sha: git('rev-parse', 'HEAD') } };
    };
    const setup = {
      steps: [{ run: `mkdir -p {{tools}}/bin && printf '#!/bin/sh\\necho preparada' > {{tools}}/bin/herramienta && chmod +x {{tools}}/bin/herramienta` }],
      path: ['{{tools}}/bin'],
    };

    const end = await runOnRunner(
      {
        ...launch,
        prompt: 'programa',
        strip: [],
        files: [],
        tools: { setup, key: 'a'.repeat(16), baseSha: launch.sha, timeoutMs: 10_000 },
        work: {
          start,
          session: { id: SESSION, data: gzipSync(line('{{RONIN_CHECKOUT}}/app.txt')).toString('base64'), fork: false },
          keepSession: true,
          author: { name: 'ronin', email: 'ronin@example.com' },
          actions: [action('git.push'), action('services.up')],
          services: { baseSha: launch.sha, manifest: null },
        },
      },
      { ...sink, call },
      undefined,
      fast,
    );

    const said = JSON.parse((end!.outcome as { output: string }).output);
    expect(calls).toEqual(['git.push dos ronin ?? antes.txt\n?? nota.txt']);
    expect(said.push).toContain(git('rev-parse', 'HEAD'));
    expect(said.up).toContain('esta máquina no tiene Docker');
    expect(said.herramienta).toBe('preparada\n');
    expect(end!.tree).toMatchObject({ head: git('rev-parse', 'HEAD'), branch: 'ronin/7/slice-1' });
    expect(said.antes).toContain('/repo/app.txt');
    expect(end!.session?.id).toBe(SESSION);
    expect(gunzipSync(Buffer.from(end!.session!.data, 'base64')).toString()).toBe(
      `${line('{{RONIN_CHECKOUT}}/app.txt')}${line('{{RONIN_CHECKOUT}}/nota.txt')}`,
    );
    expect(await db.selectFrom('runner_run_calls').selectAll().execute()).toEqual([]);
  });

  it('says the limit it hit, for the account', async () => {
    const end = await runOnRunner({ ...launch, prompt: `límite ${launch.prompt}` }, sink, undefined, fast);

    expect(end?.outcome).toMatchObject({ kind: 'limit', hint: { window: 'five_hour' } });
  });

  it('stops there when a person cancels it', async () => {
    const cancel = new AbortController();

    const running = runOnRunner({ ...launch, prompt: `espera ${launch.prompt}` }, sink, cancel.signal, fast);
    await vi.waitFor(() => expect(events.length).toBeGreaterThan(1), 5_000);
    cancel.abort();

    expect((await running)?.outcome).toMatchObject({ kind: 'failed', message: expect.stringContaining('cancelled') });
  });

  it('goes on in the central node when the runner is lost, turned off, or cannot start it', async () => {
    const waiting = { ...launch, prompt: `espera ${launch.prompt}` };

    const broken = await runOnRunner({ ...launch, sha: 'a'.repeat(40) }, sink, undefined, fast);
    const lost = await runOnRunner({ ...waiting, runId: 'r2' }, sink, undefined, { ...fast, lostMs: -1 });
    const off = runOnRunner({ ...waiting, runId: 'r3' }, sink, undefined, fast);
    await vi.waitFor(async () => expect(await db.selectFrom('runner_run_events').selectAll().execute()).not.toEqual([]), 5_000);
    await machine.stop();

    expect([broken, lost, await off]).toEqual([null, null, null]);
    expect(said.filter((text) => text.endsWith('Sigue en el nodo central.'))).toHaveLength(3);
  });

  it('waits for a runner when the workspace does not use the central node', async () => {
    await db.updateTable('workspaces').set({ central_runs: 'never' }).execute();
    const pause = (on: boolean) =>
      db
        .updateTable('runners')
        .set({ paused_at: on ? new Date().toISOString() : null })
        .execute();
    await pause(true);

    const running = runOnRunner(launch, sink, undefined, { ...fast, waitMs: 20 });
    await vi.waitFor(() => expect(said).toEqual(['Espera un runner libre.']));
    await pause(false);
    const end = await running;
    const broken = await runOnRunner({ ...launch, sha: 'a'.repeat(40) }, sink, undefined, { ...fast, waitMs: 20 });

    expect(end?.outcome).toEqual({ kind: 'succeeded', output: 'listo' });
    expect(broken?.outcome).toMatchObject({ kind: 'failed', message: expect.stringContaining('Ningún runner del workspace pudo correrla') });
  });

  it('stops waiting when a person cancels it', async () => {
    await db.updateTable('workspaces').set({ central_runs: 'never' }).execute();
    await db.updateTable('runners').set({ paused_at: new Date().toISOString() }).execute();
    const cancel = new AbortController();

    const running = runOnRunner(launch, sink, cancel.signal, { ...fast, waitMs: 20 });
    await vi.waitFor(() => expect(said).toHaveLength(1));
    cancel.abort();

    expect((await running)?.outcome).toMatchObject({ kind: 'failed', message: 'la corrida se canceló' });
  });

  it('takes no run without a free runner of its workspace', async () => {
    const other = await runOnRunner({ ...launch, repo: 'contoso/contoso' }, sink, undefined, fast);
    await db.updateTable('runners').set({ paused_at: new Date().toISOString() }).execute();
    const paused = await runOnRunner(launch, sink, undefined, fast);

    expect([other, paused]).toEqual([null, null]);
    expect(said).toEqual([]);
  });
});
