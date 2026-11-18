import { readFile, rename, rm, stat } from 'node:fs/promises';
import type { Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import type { Db } from '../db/db.js';
import { log } from '../logger.js';

// The repos in the database (#662). With DATABASE_URL, each repo's entry
// (what repos.json had for it) is its project's `config`: that's where
// loadRepos reads them and where Ajustes writes them. repos.json is only
// imported, at the API's start (importReposFile): the repos the base doesn't
// have yet go in, and the file is renamed so it isn't read again. Until
// the base has one, loadRepos still reads the file.

// The installation's workspace, where an imported repo goes
// (platform/integrations/registry/credentials.ts's WORKSPACE_SLUG).
const WORKSPACE_SLUG = 'default';

// The entries, in the order they were added; null while the base has none.
export async function reposInDb(db: Db): Promise<Array<Record<string, unknown>> | null> {
  const rows = await db.selectFrom('projects').select(['repo', 'config']).where('archived_at', 'is', null).orderBy('id').execute();
  const entries = rows.filter((r) => typeof r.config?.productRepo === 'string').map((r) => r.config as Record<string, unknown>);
  return entries.length ? entries : null;
}

// One repo's entry, written whole (Ajustes, domains/settings/repos.ts).
export async function saveRepoConfig(db: Db, repo: string, config: Record<string, unknown>): Promise<void> {
  const done = await db
    .updateTable('projects')
    .set({ config: JSON.stringify(config) })
    .where('repo', '=', repo)
    .executeTakeFirst();
  if (!done.numUpdatedRows) throw new Error(`${repo} no está en la base`);
}

async function workspaceId(db: Kysely<Database>): Promise<string> {
  const found = await db.selectFrom('workspaces').select('id').where('slug', '=', WORKSPACE_SLUG).executeTakeFirst();
  if (found) return found.id;
  // A base the model's import hasn't filled yet (domains/model/bootstrap.ts): its workspace, as it would make it.
  return (await db.insertInto('workspaces').values({ slug: WORKSPACE_SLUG, name: 'ronin', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

// repos.json into the base, at the start (#662). The first time (no
// `<file>.importado` yet), the file wins: the base had a copy the model's
// import made, maybe an hour old. After that, only the repos the base
// doesn't have go in, so a file written again (`ronin init`, the personal
// mode's RONIN_PERSONAL_REPOS) adds repos without undoing what Ajustes
// changed. Each entry is checked before (`validate`, loadRepos's rules).
// The file is kept, renamed, as a backup.
export async function importReposFile(db: Db, path: string, validate: (list: unknown) => unknown[]): Promise<{ added: string[]; updated: string[] } | null> {
  if (!(await exists(path))) return null;
  const list = validate(JSON.parse(await readFile(path, 'utf8'))) as Array<Record<string, unknown> & { productRepo: string }>;
  const first = !(await exists(`${path}.importado`));
  const added: string[] = [];
  const updated: string[] = [];
  await db.transaction().execute(async (trx) => {
    const workspace = await workspaceId(trx);
    for (const entry of list) {
      const row = await trx.selectFrom('projects').select(['id', 'config']).where('repo', '=', entry.productRepo).executeTakeFirst();
      if (!row) {
        await trx
          .insertInto('projects')
          .values({ workspace_id: workspace, repo: entry.productRepo, config: JSON.stringify(entry) })
          .execute();
        added.push(entry.productRepo);
      } else if (first || typeof row.config?.productRepo !== 'string') {
        await trx
          .updateTable('projects')
          .set({ config: JSON.stringify(entry) })
          .where('id', '=', row.id)
          .execute();
        updated.push(entry.productRepo);
      }
    }
  });
  // A file that brought nothing (the personal mode writes its repos on
  // every start) is all in the base already: it goes, with no backup.
  if (!first && !added.length && !updated.length) {
    await rm(path);
    return { added, updated };
  }
  const backup = first ? `${path}.importado` : `${path}.importado-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  await rename(path, backup);
  log.info(
    `repositorios: ${path} importado a la base (${added.length} nuevos${updated.length ? `, ${updated.length} al día con el archivo` : ''}); queda como ${backup}`,
  );
  return { added, updated };
}
