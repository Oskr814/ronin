import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { RunScope } from '@platform/actions/catalog.js';
import { checkoutState, executeAction, rootCheckout } from '@platform/actions/executors.js';
import { startActionsServer, type ActionsServer } from '@platform/actions/server.js';
import { GithubClient } from '@platform/integrations/github/client.js';
import { GithubCode } from '@platform/integrations/github/code.js';
import { startGithubSimulator, type RunningSimulator } from '@platform/integrations/github/simulator/server.js';
import { ClaudeAgent } from '@platform/integrations/claude/agent.js';

// The scripted claude of the demo (#1018) through ronin's real path: the
// Claude agent spawns it, the run's actions server answers only its
// processes (peer.ts), and git.push and pr.create go to the GitHub
// simulator in git mode. What agent-task.ts's runPrepared does for an
// implement-slice run, without the rest of ronin's world (the repo's
// registry, the run's record): the worktree, the scope and the server.

// The quota registry and the account's usage are in the database (#831).
useTestDb(['quotas', 'repo_state', 'claude_usage', 'claude_usage_history']);

const ROOT = resolve(import.meta.dirname, '../../../../../..');
const MAIN = join(import.meta.dirname, 'main.ts');
const TSX = import.meta.resolve('tsx');
const REPO = 'northwind/shoppingcart';
const BRANCH = 'ronin/12/slice-1';
// A clone, a cold start of tsx and a push: more than vitest's default 5s under a full run.
const TIMEOUT = 30_000;

// Async: the simulator answers from this same process.
const run = promisify(execFile);

// Without the machine's git configuration, for ronin's git too (host().exec
// inherits it): an insteadOf would send the push elsewhere.
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };

const git = async (cwd: string, ...args: string[]) => (await run('git', args, { cwd, env: process.env })).stdout.trim();

let dir: string;
let gh: RunningSimulator | undefined;
let server: ActionsServer | null;
let saved: Record<string, string | undefined>;

beforeEach(async () => {
  saved = Object.fromEntries(Object.keys(GIT_ENV).map((key) => [key, process.env[key]]));
  Object.assign(process.env, GIT_ENV);
  dir = mkdtempSync(join(tmpdir(), 'ronin-scripted-agent-'));
  gh = await startGithubSimulator({ gitRoot: join(dir, 'sim'), autoCheck: null });
  gh.sim.addRepo(REPO, { files: { 'README.md': '# shoppingcart\n' } });
  server = null;
}, TIMEOUT);

afterEach(async () => {
  await server?.close();
  await gh?.stop();
  gh = undefined;
  rmSync(dir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// The simulator of the test, once beforeEach started it.
function running(): RunningSimulator {
  if (!gh) throw new Error('el simulador no arrancó');

  return gh;
}

// bin/scripted-claude runs the built script; here, its source through tsx
// (the tests run before the build). exec: the bound pid is the script's.
function scriptedClaude(): string {
  const command = join(dir, 'scripted-claude');
  writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" --import "${TSX}" "${MAIN}" "$@"\n`);
  chmodSync(command, 0o755);

  return command;
}

// The code integration as ronin's account on the simulator.
async function roninCode(): Promise<GithubCode> {
  const { token } = running().sim.addUser('ronin-bot');
  const client = new GithubClient({ token, baseUrl: running().url });

  return GithubCode.connect({ connectionId: 'conn-github', client, profile: 'service_account', clientFor: async () => client });
}

describe('the scripted claude through the Claude agent', () => {
  it(
    'opens a pull request through the real actions server',
    async () => {
      const repo = join(dir, 'repo');
      const worktree = join(dir, 'worktree');
      await git(dir, 'clone', '-q', `${running().url}/git/${REPO}.git`, repo);
      await git(repo, 'worktree', 'add', '-q', '-b', BRANCH, worktree, 'origin/main');
      const checkout = rootCheckout(worktree, repo);
      const scope: RunScope = {
        headRef: BRANCH,
        startSha: await git(worktree, 'rev-parse', 'HEAD'),
        push: { mode: 'branch', baseSha: await git(repo, 'rev-parse', 'origin/main'), remoteSha: null },
        pr: { base: 'main', draft: false },
        threads: [],
        triggers: [],
        allowed: ['git.push', 'pr.create', 'result.report'],
      };
      const code = await roninCode();
      const openChange = async ({ title, body }: { title: string; body: string }) => {
        const opened = await code.getChange(await code.openChange({ project: { repo: REPO }, branch: BRANCH, base: 'main', title, body, draft: false }));

        return { number: opened.number, url: opened.url };
      };
      server = await startActionsServer({
        scope,
        label: 'implement-slice #12',
        checkout: () => checkoutState(checkout, scope),
        execute: (action) => executeAction(scope, checkout, action, { openChange }),
        // Who calls is read in /proc, which only Linux has: elsewhere, the run's credential is enough here.
        ...(process.platform === 'linux' ? {} : { fromRun: () => true }),
      });
      const agent = new ClaudeAgent({
        connectionId: 'conn-claude',
        account: 'northwind',
        command: scriptedClaude(),
        baseEnv: { PATH: process.env.PATH, HOME: dir },
      });
      const workspace = {
        path: worktree,
        env: { PATH: `${join(ROOT, 'bin')}:${process.env.PATH}`, RONIN_ACTIONS_URL: server.url, RONIN_ACTIONS_TOKEN: server.token, ...GIT_ENV },
        onSpawn: server.bind,
      };
      const prompt = `Usa la skill ronin:implement. Eres ronin, en el issue #12. Implementa esta slice.\n\nTrabajas en la rama "${BRANCH}", sobre "main".`;

      const result = await agent.run({ runId: 'run-1', prompt, needs: { sealed: true, actions: true, plugins: true } }, workspace);

      expect(result).toMatchObject({ status: 'succeeded' });
      expect(server.calls.map((c) => [c.name, c.outcome])).toEqual([
        ['git.push', 'ok'],
        ['pr.create', 'ok'],
        ['result.report', 'ok'],
      ]);
      const pulls = running().sim.pullsOf(REPO, BRANCH);
      expect(pulls).toHaveLength(1);
      expect(pulls[0]).toMatchObject({ state: 'open', title: 'La lista de pedidos se filtra por estado' });
      expect(await git(repo, 'ls-remote', 'origin', `refs/heads/${BRANCH}`)).toContain(await git(worktree, 'rev-parse', 'HEAD'));
    },
    TIMEOUT,
  );

  it('refuses a call that does not come from the run', async () => {
    server = await startActionsServer({
      scope: { threads: [], triggers: [], allowed: ['result.report'] },
      label: 'implement-slice #12',
      checkout: async () => ({ head: '', parentOfHead: null, parentOfStart: null, dirty: false, onBase: false, onStart: false }),
      execute: async () => ({}),
    });
    server.bind(process.pid + 1_000_000);

    const answer = await fetch(`${server.url}/actions`, { headers: { authorization: `Bearer ${server.token}` } });

    expect(answer.status).toBe(403);
  });
});
