import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Db } from '@platform/db/db.js';
import { installationConnections } from '../model/bootstrap.js';
import { Recorder } from '../model/recorder.js';
import { claudeAccounts } from '../model/installation.js';
import { addRepo, createWorkspace, setWorkspaceAgent } from './workspaces.js';

// For tests (#662): an installation as someone leaves it before the first
// import, now that nothing makes a workspace on its own. Its connections
// (what the API makes when it starts), a first workspace with them (its
// Claude accounts too, though none has a token),
// and each repo in it, with its entry as its project's configuration.
export async function seedWorkspace(
  db: Db,
  repos: RepoEntry[],
  opts: { slug?: string; name?: string; roninLogin?: string; personal?: boolean; githubApp?: boolean } = {},
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await installationConnections(new Recorder(trx), {
      roninLogin: (opts.roninLogin ?? 'ronin-bot').toLowerCase(),
      accounts: claudeAccounts(repos),
      githubApp: opts.githubApp ?? false,
      personal: opts.personal ?? false,
    });
  });
  const slug = opts.slug ?? 'default';
  await createWorkspace(db, { name: opts.name ?? 'ronin', slug }, 'test');
  const claude = await db.selectFrom('connections').select(['id', 'config']).where('integration', '=', 'claude').orderBy('id').execute();
  for (const { id } of claude) await setWorkspaceAgent(db, slug, id, true, 'test');
  // Its default, only the account named so; with others, none is.
  await db
    .updateTable('workspaces')
    .set({ default_agent_connection_id: claude.find((c) => c.config?.account === 'default')?.id ?? null })
    .where('slug', '=', slug)
    .execute();
  for (const entry of repos) {
    await addRepo(db, entry.productRepo, slug, entry.productRepoPath, 'test');
    await db
      .updateTable('projects')
      .set({ config: JSON.stringify(entry) })
      .where('repo', '=', entry.productRepo)
      .execute();
  }
}
