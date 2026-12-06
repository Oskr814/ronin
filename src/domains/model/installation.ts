import { sql } from 'kysely';
import { config } from '@platform/config/config.js';
import { install } from '@platform/config/reach.js';
import type { Db } from '@platform/db/db.js';
import { loadRepos } from '@platform/config/repos.js';
import { installationConnections } from './bootstrap.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { accountName } from '@platform/claude/claude-usage.js';
import { Recorder } from './recorder.js';
import type { ClaudeAccount } from './types.js';

// The Claude accounts the repos use, each with its repos.
export function claudeAccounts(repos: RepoEntry[]): ClaudeAccount[] {
  const accounts = new Map<string, ClaudeAccount>();
  for (const entry of repos) {
    const dir = entry.claudeConfigDir ?? config.claudeConfigDir ?? '';
    const name = accountName(dir);
    const account = accounts.get(name) ?? { name, claudeConfigDir: dir, repos: [] };
    account.repos!.push(entry.productRepo);
    accounts.set(name, account);
  }

  return [...accounts.values()];
}

// What an installation has before its first workspace (#662): its GitHub
// connection and one per Claude account (its repos' and the global one),
// made when the API starts: the first workspace, created by hand, takes
// these (workspaces.ts).
export async function prepareInstallation(db: Db): Promise<void> {
  const repos = await loadRepos();
  const accounts = claudeAccounts(repos);
  const global = claudeAccounts([{ productRepo: '', productRepoPath: '' }])[0];
  if (!accounts.some((a) => a.name === global.name)) accounts.push({ ...global, repos: [] });

  await db.transaction().execute(async (trx) => {
    // Two processes starting at once write them once.
    await sql`select pg_advisory_xact_lock(hashtext('installation-connections'))`.execute(trx);
    await installationConnections(new Recorder(trx), {
      roninLogin: config.githubLogin.toLowerCase(),
      accounts,
      githubApp: Boolean(config.githubApp.appId),
      personal: install().ownAccount,
    });
  });
}
