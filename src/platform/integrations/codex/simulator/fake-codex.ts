import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A stand-in for the `codex` command, for the tests of the Codex agent
// (#921): a script that, as `codex exec`, prints the JSONL a scenario says
// and exits with its code; and as `codex app-server`, answers ronin's
// JSON-RPC, sends the notifications and approval requests of each turn the
// scenario scripts, and records what ronin answered. The scenario is a file
// in the run's folder, so it reaches the script whatever environment the run
// gets; every call leaves next to it its arguments, part of its environment,
// what it read on stdin and what its CODEX_HOME had.

export interface FakeCodexTurn {
  // Requests to ronin before the turn ends (approvals), each answered.
  requests?: Array<{ method: string; params: unknown }>;
  // Notifications, in order (item/started, item/completed…).
  notifications?: Array<{ method: string; params: unknown }>;
  status?: 'completed' | 'failed' | 'interrupted';
  error?: { message: string; codexErrorInfo?: string };
}

export interface FakeCodexScenario {
  // exec: the lines it prints to stdout, in order.
  stdout?: string[];
  stderr?: string[];
  exitCode?: number;
  sleepMs?: number;
  // app-server: the thread it opens, and each turn.
  thread?: string;
  turns?: FakeCodexTurn[];
  // exec: the session file it leaves in its CODEX_HOME, under this id, with these lines.
  session?: { id: string; lines: unknown[] };
  // app-server: what model/list answers (#1019), in codex's shapes, a page
  // each; or the error it answers with.
  models?: unknown[][];
  modelsError?: string;
  // app-server: what account/read and account/rateLimits/read answer (#1019).
  account?: unknown;
  rateLimits?: unknown;
  // login --device-auth: what it prints, how long it waits for the browser,
  // and how it ends; with code 0 it leaves `auth` as the account's auth.json.
  login?: { stdout: string[]; waitMs?: number; exitCode?: number; auth?: unknown };
}

export interface FakeCodexCall {
  argv: string[];
  env: Record<string, string | null>;
  stdin: string;
  // What its CODEX_HOME had: config.toml, whether there was a login, the skills and agents.
  home: { config: string | null; auth: boolean; skills: string[]; agents: string[] };
}

const SCENARIO = '.fake-codex.json';
const CALLS = '.fake-codex-calls.jsonl';
const RPC = '.fake-codex-rpc.jsonl';
const SEEN_ENV = ['CODEX_HOME', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GH_TOKEN', 'NODE_ENV', 'RONIN_SECRET', 'HOME', 'RONIN_APP_PROCESS'];

const SCRIPT = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const env = {};
for (const key of ${JSON.stringify(SEEN_ENV)}) env[key] = process.env[key] ?? null;
const home = process.env.CODEX_HOME || '';
const list = (dir) => { try { return fs.readdirSync(dir).sort(); } catch { return []; } };
const seen = {
  config: fs.existsSync(path.join(home, 'config.toml')) ? fs.readFileSync(path.join(home, 'config.toml'), 'utf8') : null,
  auth: fs.existsSync(path.join(home, 'auth.json')),
  skills: list(path.join(home, 'skills')).map((d) => { try { return /^name:\\s*(.+)$/m.exec(fs.readFileSync(path.join(home, 'skills', d, 'SKILL.md'), 'utf8'))[1]; } catch { return d; } }),
  agents: list(path.join(home, 'agents')),
};
const scenario = fs.existsSync(${JSON.stringify(SCENARIO)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(SCENARIO)}, 'utf8')) : {};
const record = (stdin) => fs.appendFileSync(${JSON.stringify(CALLS)}, JSON.stringify({ argv: process.argv.slice(2), env, stdin, home: seen }) + '\\n');

if (process.argv[2] === 'app-server') {
  record('');
  const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
  const turns = scenario.turns ?? [];
  let turnNo = 0;
  let nextId = 1000;
  const waiting = new Map();
  const thread = scenario.thread ?? 'thread-1';
  const runTurn = async (turnId) => {
    const turn = turns[turnNo++] ?? {};
    send({ method: 'turn/started', params: { threadId: thread, turn: { id: turnId } } });
    for (const r of turn.requests ?? []) {
      const id = nextId++;
      const answered = new Promise((resolve) => waiting.set(id, resolve));
      send({ id, method: r.method, params: r.params });
      await answered;
    }
    for (const n of turn.notifications ?? []) send(n);
    send({ method: 'turn/completed', params: { threadId: thread, turn: { id: turnId, status: turn.status ?? 'completed', error: turn.error ?? null } } });
  };
  let buffer = '';
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\\n')) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (!line.trim()) continue;
      const m = JSON.parse(line);
      fs.appendFileSync(${JSON.stringify(RPC)}, JSON.stringify(m) + '\\n');
      if (m.method === undefined && waiting.has(m.id)) { waiting.get(m.id)(m.result); waiting.delete(m.id); continue; }
      if (m.method === 'initialize') send({ id: m.id, result: { userAgent: 'fake', codexHome: home } });
      else if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: thread } } });
      else if (m.method === 'thread/resume') send({ id: m.id, result: { thread: { id: m.params.threadId } } });
      else if (m.method === 'thread/fork') send({ id: m.id, result: { thread: { id: thread } } });
      else if (m.method === 'turn/start') { const turnId = 'turn-' + (turnNo + 1); send({ id: m.id, result: { turn: { id: turnId } } }); void runTurn(turnId); }
      else if (m.method === 'turn/interrupt') send({ id: m.id, result: {} });
      else if (m.method === 'model/list') {
        if (scenario.modelsError) send({ id: m.id, error: { code: -32000, message: scenario.modelsError } });
        else {
          const pages = scenario.models ?? [[]];
          const at = m.params && m.params.cursor ? Number(m.params.cursor) : 0;
          send({ id: m.id, result: { data: pages[at] ?? [], nextCursor: at + 1 < pages.length ? String(at + 1) : null } });
        }
      }
      else if (m.method === 'account/read') send({ id: m.id, result: { account: scenario.account ?? null, requiresOpenaiAuth: true } });
      else if (m.method === 'account/rateLimits/read') send(scenario.rateLimits ? { id: m.id, result: scenario.rateLimits } : { id: m.id, error: { message: 'not logged in' } });
      else if (m.id !== undefined) send({ id: m.id, result: {} });
    }
  });
  process.stdin.on('end', () => process.exit(0));
} else if (process.argv[2] === 'login') {
  record('');
  const login = scenario.login ?? { stdout: [] };
  for (const line of login.stdout) process.stdout.write(line + '\\n');
  setTimeout(() => {
    const code = login.exitCode ?? 0;
    if (code === 0) fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify(login.auth ?? {}));
    process.exit(code);
  }, login.waitMs ?? 0);
} else {
  let stdin = '';
  process.stdin.on('data', (c) => { stdin += c; });
  process.stdin.on('end', () => {
    record(stdin);
    if (scenario.session) {
      const dir = path.join(home, 'sessions', '2026', '12', '14');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'rollout-2026-12-14T00-00-00-' + scenario.session.id + '.jsonl'), scenario.session.lines.map((l) => JSON.stringify(l)).join('\\n') + '\\n');
    }
    for (const line of scenario.stdout ?? []) process.stdout.write(line + '\\n');
    for (const line of scenario.stderr ?? []) process.stderr.write(line + '\\n');
    setTimeout(() => process.exit(scenario.exitCode ?? 0), scenario.sleepMs ?? 0);
  });
}
`;

export function installFakeCodex(): string {
  const command = join(mkdtempSync(join(tmpdir(), 'ronin-fake-codex-')), 'codex');
  writeFileSync(command, SCRIPT);
  chmodSync(command, 0o755);

  return command;
}

export function scriptCodex(dir: string, scenario: FakeCodexScenario): void {
  writeFileSync(join(dir, SCENARIO), JSON.stringify(scenario));
}

const lines = <T>(path: string): T[] =>
  existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as T)
    : [];

export const codexCallsIn = (dir: string): FakeCodexCall[] => lines(join(dir, CALLS));

// What ronin sent the app-server: its calls and its answers.
export const codexRpcIn = (dir: string): Array<{ id?: number; method?: string; params?: any; result?: any }> => lines(join(dir, RPC));

// The JSONL `codex exec --json` prints, in its shapes.
export const ev = {
  thread: (id: string) => JSON.stringify({ type: 'thread.started', thread_id: id }),
  turnStarted: () => JSON.stringify({ type: 'turn.started' }),
  says: (text: string, id = 'item_1') => JSON.stringify({ type: 'item.completed', item: { id, type: 'agent_message', text } }),
  runs: (command: string, id = 'item_2') => JSON.stringify({ type: 'item.started', item: { id, type: 'command_execution', command, status: 'in_progress' } }),
  ran: (command: string, exitCode: number, output = '', id = 'item_2') =>
    JSON.stringify({
      type: 'item.completed',
      item: { id, type: 'command_execution', command, exit_code: exitCode, aggregated_output: output, status: 'completed' },
    }),
  changed: (paths: string[], id = 'item_3') =>
    JSON.stringify({
      type: 'item.completed',
      item: { id, type: 'file_change', changes: paths.map((path) => ({ path, kind: 'update' })), status: 'completed' },
    }),
  turnCompleted: (input = 1000, output = 100, cached = 800) =>
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: 0 } }),
  turnFailed: (message: string) => JSON.stringify({ type: 'turn.failed', error: { message } }),
  error: (message: string) => JSON.stringify({ type: 'error', message }),
};
