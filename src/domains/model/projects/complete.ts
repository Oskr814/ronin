import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { projectsToSettle, setCompleted, type StoredProject } from './store.js';
import { readProject, type ResolveIssues } from './sync.js';

// The projects ronin made (#1352): one whose issues are all finished is
// completed in its tracker and in the model. A person's is never touched.

// A tick's, after reading them. Each one is tried once: if its tracker
// doesn't let it (it can't, a permission, it fails), it's completed in the
// model alone. It's tried again only after it had something pending.
export async function completeProjects(db: Db, resolve: ResolveIssues, repo: string): Promise<void> {
  for (const project of await projectsToSettle(db, repo)) {
    if (project.pending) {
      await setCompleted(db, project.id, false);
      log.info(`proyectos: ${nameOf(project)} vuelve a tener algo pendiente`);
      continue;
    }

    // All of it canceled: there's nothing completed to say.
    if (!project.children.some((c) => c.done)) continue;

    const told = await completeInTracker(db, resolve, project);
    await setCompleted(db, project.id, true);
    log.info(`proyectos: ${nameOf(project)} quedó completado${told ? '' : ', solo en ronin'}`);
  }
}

const nameOf = (project: StoredProject) => project.key ?? project.title;

// Whether its tracker has it as completed.
async function completeInTracker(db: Db, resolve: ResolveIssues, project: StoredProject): Promise<boolean> {
  if (!project.open) return true;

  try {
    const issues = await resolve(project.connectionId);
    if (!issues.completeProject) return false;

    await issues.completeProject({ connectionId: project.connectionId, kind: 'project', id: project.externalId });
  } catch (error) {
    log.error(`proyectos: no se pudo completar ${nameOf(project)} en su tracker`, error);
    return false;
  }

  // Its state there, for its page.
  await readProject(db, resolve, project).catch((error: unknown) => log.error(`proyectos: no se pudo leer ${nameOf(project)}`, error));

  return true;
}
