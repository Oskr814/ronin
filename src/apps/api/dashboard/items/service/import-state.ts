import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { refKey } from '@domains/model/keys.js';
import { closedWorkView } from '@domains/model/resume.js';
import { unsurePrsOf } from '@domains/model/imports/save.js';
import type { ItemDetail, ItemRef, RepoGithub } from '../types.js';

// What an item's page says of the import (#1292): whether its issue can be
// imported, which pull requests wait for someone to say whose they are, and
// how its work ended, if it did (#1423).
// `gh`: its open pull requests now, as the model stopped following them when it ended.
export async function importStateOf(repo: string, ref: ItemRef, gh?: Pick<RepoGithub, 'prs'>): Promise<Pick<ItemDetail, 'importable' | 'unsurePrs' | 'ended'>> {
  if (ref.kind === 'pr') return {};
  if (ref.kind === 'work' && ref.pending) return { importable: true };

  try {
    const db = getDb();
    const { connectionId, id } = ref.kind === 'work' ? ref.tracker : { connectionId: await githubIssuesOf(repo), id: refKey(repo, ref.number) };
    if (!connectionId) return {};

    const work = await db
      .selectFrom('external_refs')
      .select(['entity_id', 'entity_type'])
      .where('entity_type', 'in', ['work', 'task'])
      .where('kind', '=', 'work')
      .where('connection_id', '=', connectionId)
      .where('external_id', '=', id)
      .executeTakeFirst();
    if (!work) return { importable: true };
    // A part's issue is its spec's.
    if (work.entity_type === 'task') return {};

    const [unsure, ended] = await Promise.all([unsurePrsOf(db, work.entity_id), closedWorkView(db, work.entity_id)]);
    const { onChange, ...rest } = ended ?? { as: 'done' as const };
    const open = onChange !== undefined && (!gh || gh.prs.some((p) => p.number === onChange));

    return {
      ...(unsure.length ? { unsurePrs: unsure.map(({ repo: of, number, title, url, issues }) => ({ repo: of, number, title, url, issues })) } : {}),
      ...(ended ? { ended: { ...rest, ...(open ? { onChange } : {}) } } : {}),
    };
  } catch (error) {
    log.error(`tablero: no se pudo leer si un issue de ${repo} está importado`, error);
    return {};
  }
}

// The connection of the repo's issues when they're GitHub's: with another
// tracker, a GitHub issue isn't one to import.
async function githubIssuesOf(repo: string): Promise<string | null> {
  const row = await getDb()
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .innerJoin('connections', 'connections.id', 'workspaces.issues_connection_id')
    .select('connections.id')
    .where('projects.repo', '=', repo)
    .where('connections.integration', '=', 'github')
    .where('connections.disabled_at', 'is', null)
    .executeTakeFirst();

  return row?.id ?? null;
}
