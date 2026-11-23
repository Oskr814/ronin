import { sql } from 'kysely';
import { config } from '@platform/config/config.js';
import { install } from '@platform/config/reach.js';
import type { Db } from '@platform/db/db.js';
import { loadRepos } from '@platform/config/repos.js';
import { installationConnections } from './bootstrap.js';
import { Recorder } from './recorder.js';
import { claudeAccounts } from './run.js';

// What an installation has before its first workspace (#662): its GitHub
// connection and one per Claude account (its repos' and the global one),
// made when the API starts. The model's import used to make them on its
// first pass, which now needs a repo, and a repo a workspace someone
// creates by hand: the first one takes these (workspaces.ts).
export async function prepareInstallation(db: Db): Promise<void> {
  const repos = await loadRepos();
  const accounts = claudeAccounts(repos);
  const global = claudeAccounts([{ productRepo: '', productRepoPath: '' }])[0];
  if (!accounts.some((a) => a.name === global.name)) accounts.push({ ...global, repos: [] });

  await db.transaction().execute(async (trx) => {
    // The same lock as the import's: both write the installation's connections.
    await sql`select pg_advisory_xact_lock(hashtext('model-import'))`.execute(trx);
    await installationConnections(new Recorder(trx), {
      roninLogin: config.githubLogin.toLowerCase(),
      accounts,
      githubApp: Boolean(config.githubApp.appId),
      personal: install().ownAccount,
    });
  });
}
