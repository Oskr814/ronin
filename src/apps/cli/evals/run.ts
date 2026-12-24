import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { ActionName, RunScope } from '@platform/actions/catalog.js';
import { checkoutState, executeAction, rootCheckout } from '@platform/actions/executors.js';
import { connectionFromRun } from '@platform/actions/peer.js';
import { startActionsServer } from '@platform/actions/server.js';
import { REPLY_STYLE_RULE } from '@platform/agents/prompts.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import type { RunResult } from '@platform/agents/run-record.js';
import { config } from '@platform/config/config.js';
import { host } from '@platform/host/host.js';
import { claudeModel } from '@platform/integrations/claude/model-name.js';
import { claudeArgs, claudeEnv, spawnClaude, type ClaudeOutcome } from '@platform/integrations/claude/process.js';
import { fixIssuePrompt, implementRules, issueText } from '@domains/develop/slices/implement/prompts.js';
import { sliceBranch } from '@domains/model/stack.js';
import type { EvalCase } from './cases.js';
import { judge, type Check } from './judge.js';
import { makeToy } from './toy.js';

// One run of a case: ronin's own skill, prompt and actions, as when an issue
// is handed to it, on the toy repository. What it pushes and the pull request
// it asks for stay here, as a stage, and nothing reaches GitHub.

// What a run leaves out of a real one: the services, since the toy
// repository has none.
const ALLOWED: ActionName[] = ['work.propose', 'git.push', 'pr.create', 'result.report'];
const KEY = 'TIENDA-1';
const REPO = 'northwind/shoppingcart';

export interface RunSettings {
  model: string;
  effort: string;
}

export interface EvalRun {
  case: string;
  attempt: number;
  // 'none': it couldn't be tried (no login, no quota, claude failed), which says nothing of ronin.
  result: 'pass' | 'fail' | 'none';
  // Why there was no result, and whether the next runs would end the same.
  why?: string;
  stop?: boolean;
  checks: Check[];
  durationMs: number;
  stats: RunResult;
}

export function evalPrompt(evalCase: EvalCase, branch: string): string {
  const issue = { number: null, key: KEY };
  const conversation = issueText({ key: KEY, url: `https://tracker.example.com/${KEY}`, title: evalCase.title, body: evalCase.body }).join('\n\n');

  return [...fixIssuePrompt({ issue, branch, base: 'origin/main', conversation }), ...implementRules(issue, branch), REPLY_STYLE_RULE].join('\n\n');
}

// Everything printed while `fn` runs, to a file: claude's steps go to ronin's log, which is the console.
async function logTo<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const { log, error } = console;
  const lines: string[] = [];
  const keep = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
  console.log = keep;
  console.error = keep;

  try {
    return await fn();
  } finally {
    console.log = log;
    console.error = error;
    await writeFile(file, `${lines.join('\n')}\n`);
  }
}

// The account claude runs with, which a sealed run doesn't get from the environment.
function accountEnv(): Record<string, string> {
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN;

  return { ...(config.claudeConfigDir ? { CLAUDE_CONFIG_DIR: config.claudeConfigDir } : {}), ...(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}) };
}

function noResult(outcome: ClaudeOutcome): Pick<EvalRun, 'why' | 'stop'> | null {
  switch (outcome.kind) {
    case 'login':
      return { why: 'Claude no tiene la sesión iniciada', stop: true };
    case 'limit':
      return { why: 'la cuenta de Claude se quedó sin cuota', stop: true };
    case 'failed':
      return { why: outcome.message.slice(0, 500) };
    // Out of time is its own doing: what it left is judged.
    case 'timed_out':
    case 'succeeded':
      return null;
  }
}

export async function runCase(evalCase: EvalCase, attempt: number, settings: RunSettings, outDir: string): Promise<EvalRun> {
  const branch = sliceBranch(KEY, 0);
  const toy = await makeToy(branch);
  const entry: RepoEntry = { productRepo: REPO, productRepoPath: toy.repo };
  await mkdir(outDir, { recursive: true });

  try {
    return await logTo(join(outDir, 'log.txt'), () => withActiveRepo(entry, () => runOn(evalCase, attempt, settings, outDir, branch, toy)));
  } finally {
    await toy.remove();
  }
}

async function runOn(
  evalCase: EvalCase,
  attempt: number,
  settings: RunSettings,
  outDir: string,
  branch: string,
  toy: Awaited<ReturnType<typeof makeToy>>,
): Promise<EvalRun> {
  const checkout = rootCheckout(toy.work, toy.repo);
  const scope: RunScope = {
    headRef: branch,
    startSha: toy.baseSha,
    push: { mode: 'branch', baseSha: toy.baseSha, remoteSha: null },
    pr: { base: 'main', draft: false },
    threads: [],
    triggers: [],
    allowed: ALLOWED,
  };
  let sha: string | null = null;
  let change: { title?: string; body: string } | null = null;
  let proposal: unknown = null;
  let stats: RunResult = {};
  const stage = {
    commit: async (c: { sha: string }) => void (sha = c.sha),
    change: async (c: { title?: string; body: string }) => {
      if (!sha) return false;
      change = c;

      return true;
    },
  };
  const entry: RepoEntry = { productRepo: REPO, productRepoPath: toy.repo };
  const server = await startActionsServer({
    scope,
    label: evalCase.name,
    checkout: () => checkoutState(checkout, scope),
    execute: (action) => withActiveRepo(entry, () => executeAction(scope, checkout, action, { stage, propose: async (p) => void (proposal = p) })),
    // Who calls is read in /proc, which only Linux has: elsewhere, the run's credential is enough here.
    ...(process.platform === 'linux' ? { fromRun: connectionFromRun } : { fromRun: () => true }),
  });

  const ghConfig = join(toy.root, 'gh');
  await mkdir(ghConfig);
  const prompt = evalPrompt(evalCase, branch);
  const started = Date.now();
  let outcome: ClaudeOutcome;

  try {
    outcome = await spawnClaude({
      command: config.claudeCommand,
      cwd: toy.work,
      args: claudeArgs(prompt, { model: claudeModel(settings.model), effort: settings.effort, pluginDir: resolve('plugin') }),
      env: claudeEnv(
        process.env,
        {
          ...accountEnv(),
          PATH: `${resolve('bin')}:${process.env.PATH ?? ''}`,
          GH_CONFIG_DIR: ghConfig,
          RONIN_ACTIONS_URL: server.url,
          RONIN_ACTIONS_TOKEN: server.token,
        },
        true,
      ),
      claudeConfigDir: config.claudeConfigDir,
      label: evalCase.name,
      timeoutMs: config.agentTaskTimeoutMs,
      onSpawn: server.bind,
      sink: { step: () => {}, result: (r) => void (stats = { ...stats, ...r }) },
    });
  } finally {
    await server.close();
  }

  const durationMs = Date.now() - started;
  const report = server.report();
  const run = { case: evalCase.name, attempt, durationMs, stats };
  await writeFile(join(outDir, 'prompt.md'), prompt);
  await writeFile(join(outDir, 'left.json'), JSON.stringify({ report, change, proposal, calls: server.calls, output: outcome.output }, null, 2));
  if (sha) await writeFile(join(outDir, 'change.diff'), (await host().exec('git', ['diff', toy.baseSha, sha], { cwd: toy.repo })).stdout);

  const none = noResult(outcome);
  if (none) return { ...run, result: 'none', ...none, checks: [] };
  const checks = await judge(evalCase, { report, sha, baseSha: toy.baseSha, opened: change !== null, repo: toy.repo });

  return { ...run, result: checks.every((c) => c.ok) ? 'pass' : 'fail', checks };
}
