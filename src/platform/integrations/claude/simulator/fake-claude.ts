import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// A stand-in for the `claude` command, for the tests of the Claude agent
// (#501, §10): a script that prints the stream-json a scenario says, in the
// shapes `claude -p` prints them (fixtures.ts), and exits with its code.
// The scenario is a file in the run's worktree, so it reaches the script
// whatever environment the run gets; every call leaves its arguments and
// part of its environment next to it.
//
// The models (#1019): `claude -p --input-format stream-json` answers the
// control request `initialize` with what scriptModels left next to the
// command (the run goes in a directory of its own, not a worktree), and
// stays until its stdin closes. Each of those calls is recorded there too.

export interface FakeClaudeScenario {
  // The lines it prints to stdout, in order.
  stdout?: string[];
  stderr?: string[];
  exitCode?: number;
  // How long it waits before exiting: a run that goes past its timeout.
  sleepMs?: number;
}

export interface FakeClaudeCall {
  argv: string[];
  env: Record<string, string | null>;
  uid: number | null;
}

const SCENARIO = '.fake-claude.json';
const CALLS = '.fake-claude-calls.jsonl';
// What a call records of its environment.
const SEEN_ENV = ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'GH_TOKEN', 'NODE_ENV', 'ANTHROPIC_API_KEY', 'RONIN_SECRET', 'PATH', 'HOME'];

const MODELS = 'initialize.json';
const STREAM_CALLS = 'stream-calls.jsonl';

const SCRIPT = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const env = {};
for (const key of ${JSON.stringify(SEEN_ENV)}) env[key] = process.env[key] ?? null;
const call = JSON.stringify({ argv: process.argv.slice(2), env, uid: process.getuid ? process.getuid() : null }) + '\\n';
const argv = process.argv.slice(2);
if (argv[argv.indexOf('--input-format') + 1] === 'stream-json' && !fs.existsSync(${JSON.stringify(SCENARIO)})) {
  fs.appendFileSync(path.join(__dirname, ${JSON.stringify(STREAM_CALLS)}), call);
  const file = path.join(__dirname, ${JSON.stringify(MODELS)});
  const answer = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  let buffer = '';
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\\n')) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (!line.trim()) continue;
      const m = JSON.parse(line);
      if (m.type !== 'control_request' || m.request?.subtype !== 'initialize') continue;
      if (!answer) process.exit(1);
      const response = answer.error
        ? { subtype: 'error', request_id: m.request_id, error: answer.error }
        : { subtype: 'success', request_id: m.request_id, response: { models: answer.models } };
      process.stdout.write(JSON.stringify({ type: 'control_response', response }) + '\\n');
    }
  });
  process.stdin.on('end', () => process.exit(0));
  return;
}
fs.appendFileSync(${JSON.stringify(CALLS)}, call);
const scenario = fs.existsSync(${JSON.stringify(SCENARIO)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(SCENARIO)}, 'utf8')) : {};
for (const line of scenario.stdout ?? []) process.stdout.write(line + '\\n');
for (const line of scenario.stderr ?? []) process.stderr.write(line + '\\n');
setTimeout(() => process.exit(scenario.exitCode ?? 0), scenario.sleepMs ?? 0);
`;

// The command, in a directory of its own.
export function installFakeClaude(): string {
  const command = join(mkdtempSync(join(tmpdir(), 'ronin-fake-claude-')), 'claude');
  writeFileSync(command, SCRIPT);
  chmodSync(command, 0o755);

  return command;
}

// What the next run in that worktree prints.
export function scriptRun(worktree: string, scenario: FakeClaudeScenario): void {
  writeFileSync(join(worktree, SCENARIO), JSON.stringify(scenario));
}

// What `initialize` answers from then on: the models, in claude's shapes, or an error.
export function scriptModels(command: string, answer: { models: unknown[] } | { error: string } | null): void {
  const file = join(dirname(command), MODELS);
  if (answer) writeFileSync(file, JSON.stringify(answer));
  else rmSync(file, { force: true });
}

// The calls that asked for the models.
export function streamCalls(command: string): FakeClaudeCall[] {
  return callsIn(dirname(command), STREAM_CALLS);
}

export function callsIn(worktree: string, file = CALLS): FakeClaudeCall[] {
  const path = join(worktree, file);
  if (!existsSync(path)) return [];

  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FakeClaudeCall);
}
