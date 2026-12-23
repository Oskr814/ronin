import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import type { ExternalProject, ProjectsRead } from '@platform/integrations/contract/projects.js';
import { placeWork } from './links.js';
import { forgetProject, markChecked, projectByRef, projectsToRead, saveProject, worksToCheck, type StoredProject } from './store.js';

// The projects read from their trackers (#954): the ones a tick reads
// again, and the one a work of ronin's is in, asked once a day while it goes.

// How the tracker of a connection is reached: the registry's, or a test's.
export type ResolveIssues = (connectionId: string) => Promise<IssuesIntegration>;

// How many works a tick asks about, per repo: the rest go on the next.
const CHECKS_PER_TICK = 20;

async function readerOf(resolve: ResolveIssues, connectionId: string): Promise<ProjectsRead | null> {
  return (await resolve(connectionId)).projects ?? null;
}

// Read again from its tracker. Gone from it: ronin forgets it, and null.
export async function readProject(db: Db, resolve: ResolveIssues, project: StoredProject): Promise<StoredProject | null> {
  const reader = await readerOf(resolve, project.connectionId);
  if (!reader) return project;

  let read: ExternalProject;
  try {
    read = await reader.get({ connectionId: project.connectionId, kind: 'project', id: project.externalId });
  } catch (error) {
    if (!isIntegrationError(error, 'not_found')) throw error;
    await forgetProject(db, project.id);
    log.info(`proyectos: ${project.key ?? project.title} ya no está en su tracker; ronin lo olvida`);
    return null;
  }

  return saveProject(db, { workspaceId: project.workspaceId, repo: project.repo }, read);
}

// What the tracker finds for `query` in the workspace, kept in `repo` so its page opens.
export async function searchProjects(
  db: Db,
  resolve: ResolveIssues,
  where: { workspaceId: string; connectionId: string; repo: string; byRepo: boolean },
  query: string,
  first: number,
): Promise<StoredProject[]> {
  const reader = await readerOf(resolve, where.connectionId);
  if (!reader) return [];

  const found = await reader.search(query, { first, ...(where.byRepo ? { project: { repo: where.repo } } : {}) });

  return Promise.all(found.map((p) => saveProject(db, { workspaceId: where.workspaceId, repo: where.repo }, p)));
}

// The project its tracker says a work is in, kept with it (#1293): known, or
// read and kept in `repo`. Returns whether it's a new one.
export async function readProjectOf(
  db: Db,
  reader: ProjectsRead,
  repo: string,
  work: { workId: string; connectionId: string; externalId: string },
): Promise<boolean> {
  const ref = await reader.of({ connectionId: work.connectionId, kind: 'work', id: work.externalId });
  const known = ref ? await projectByRef(db, ref.connectionId, ref.id) : null;
  if (!ref || known) {
    await placeWork(db, work.workId, known?.id ?? null);
    return false;
  }

  const { workspace_id: workspaceId } = await db.selectFrom('works').select('workspace_id').where('id', '=', work.workId).executeTakeFirstOrThrow();
  const project = await saveProject(db, { workspaceId, repo }, await reader.get(ref));
  await placeWork(db, work.workId, project.id);

  return true;
}

// The project of each work of `repo` that goes on and wasn't asked about
// in the last day: known, or read and kept in `repo`.
export async function discoverProjects(db: Db, resolve: ResolveIssues, repo: string): Promise<number> {
  let found = 0;
  for (const work of await worksToCheck(db, repo, CHECKS_PER_TICK)) {
    const reader = await readerOf(resolve, work.connectionId);
    if (reader && (await readProjectOf(db, reader, repo, work))) found += 1;
    await markChecked(db, work.workId);
  }

  return found;
}

// A tick's: the projects of the works delegated meanwhile, and every one
// someone needs read again. A failure is only logged: the next tick tries again.
export async function followProjects(db: Db, resolve: ResolveIssues, repo: string): Promise<void> {
  const found = await discoverProjects(db, resolve, repo).catch((error: unknown) => {
    log.error(`proyectos: no se pudo leer en qué proyecto está cada issue de ${repo}`, error);
    return 0;
  });
  if (found) log.info(`proyectos: ${found} nuevo${found === 1 ? '' : 's'} en ${repo}, de los issues delegados`);

  for (const project of await projectsToRead(db, repo)) {
    await readProject(db, resolve, project).catch((error: unknown) => log.error(`proyectos: no se pudo leer ${project.key ?? project.title}`, error));
  }
}
