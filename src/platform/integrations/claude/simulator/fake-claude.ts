import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A stand-in for the `claude` command, for the tests of the Claude agent
// (#501, §10): a script that prints the stream-json a scenario says, in the
// shapes `claude -p` prints them (fixtures.ts), and exits with its code.
// The scenario is a file in the run's worktree, so it reaches the script
// whatever environment the run gets; every call leaves its arguments and
// part of its environment next to it.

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

const SCRIPT = `#!/usr/bin/env node
const fs = require('node:fs');
const env = {};
for (const key of ${JSON.stringify(SEEN_ENV)}) env[key] = process.env[key] ?? null;
fs.appendFileSync(${JSON.stringify(CALLS)}, JSON.stringify({ argv: process.argv.slice(2), env, uid: process.getuid ? process.getuid() : null }) + '\\n');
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

export function callsIn(worktree: string): FakeClaudeCall[] {
  const path = join(worktree, CALLS);
  if (!existsSync(path)) return [];

  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FakeClaudeCall);
}
