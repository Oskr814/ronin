import { join } from 'node:path';
import { APP_MANIFEST_FILE, parseAppManifest } from '../product-app/manifest.js';
import { config } from '@platform/config/config.js';
import { applyLinearSoon, queueLinearAssignment } from '@platform/linear/linear-assign.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import type { Session } from '@domains/access/types.js';
import { createIssue } from '@platform/github/github-as-user.js';
import { DomainError } from '@platform/errors.js';
import { modelWrites } from '@domains/model/writes.js';
import { host } from '@platform/host/host.js';
import { getDb, type Db } from '@platform/db/db.js';
import { issueResource } from '@platform/locks/locks.js';
import { log } from '@platform/logger.js';
import type { Wake } from './types.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { createCommand } from '@platform/commands/store.js';
import { createTrackerWork } from '@domains/model/tracker-work.js';
import { workItemId } from './works.js';

// The dashboard's "Nuevo issue" (#100): an issue created on GitHub as
// whoever is logged in (#93), never through Linear — with the two-way sync
// it shows up there too, and the button keeps working if Linear goes. Then,
// if asked: delegated to ronin (the route's `delegate`, items/actions.ts's
// delegateIssue, in every mode since B5c), or a spike or a spec asked of
// ronin as from the issue's Acciones (#831: nothing is asked in a comment).
// With Linear (#101), a project and a cycle can be chosen: applied once the
// sync creates the issue there (platform/linear/linear-assign.ts).
//
// In personal mode (#503) a spike or a spec isn't offered: a spike is asked
// from the issue's Acciones.
//
// With the workspace's issues in another tracker (Linear), it's created
// there instead, and made a work of the model right away (createInTracker):
// a GitHub issue wouldn't be one of the workspace's works. A /spike isn't
// there: a tracker's work has no spike, only a /spec or being delegated.

export type AfterCreate = 'none' | 'assign' | 'spike' | 'spec';

export interface NewIssue {
  title: string;
  body: string;
  after: AfterCreate;
  app?: string;
  instruction?: string;
  // Linear's ids, from the repo's planning.
  projectId?: string;
  cycleId?: string;
}

export class NewIssueError extends DomainError {}

const TITLE_MAX = 256;
const BODY_MAX = 60_000;

// The apps of the repo's ronin.app.json, each with its folder: the one on
// the base branch ronin works from (the checkout can be on any branch), or
// the checkout's if git can't say. None if there's no manifest.
export async function repoAppPaths(entry: RepoEntry): Promise<Record<string, string>> {
  const base = entry.worktreeBaseRef ?? config.worktreeBaseRef;
  const raw = await host()
    .exec('git', ['show', `${base}:${APP_MANIFEST_FILE}`], { cwd: entry.productRepoPath, maxBuffer: 10 * 1024 * 1024 })
    .then(
      ({ stdout }) => stdout,
      () => host().fs.readFile(join(entry.productRepoPath, APP_MANIFEST_FILE), 'utf8'),
    )
    .catch(() => null);
  if (raw === null) return {};
  try {
    return Object.fromEntries(Object.entries(parseAppManifest(raw).apps).map(([name, app]) => [name, app.path]));
  } catch {
    return {};
  }
}

// Their names, for /spike, /spec, /prototype and /preview.
export async function repoApps(entry: RepoEntry): Promise<string[]> {
  return Object.keys(await repoAppPaths(entry));
}

// The projects and cycles a project or a cycle can be chosen from.
interface Planning {
  projects: Array<{ id: string }>;
  cycles: Array<{ id: string }>;
}

// `tracker`: the workspace's issues are in another tracker (Linear).
export function parseNewIssue(
  raw: Record<string, unknown>,
  apps: string[],
  { planning, personal = false, tracker = false }: { planning?: Planning | undefined; personal?: boolean; tracker?: boolean } = {},
): NewIssue {
  if (personal && (raw.after === 'spike' || raw.after === 'spec'))
    throw new NewIssueError(`En modo personal, /${raw.after} no se pide al crear el issue: créalo y pide el spike desde Acciones del issue.`);
  if (tracker && raw.after === 'spike')
    throw new NewIssueError('Los issues de este workspace están en otro tracker y no admiten /spike: se puede pedir un /spec o delegarlo a ronin.');
  const linear: Pick<NewIssue, 'projectId' | 'cycleId'> = {};
  if (typeof raw.projectId === 'string' && raw.projectId) {
    if (!planning?.projects.some((p) => p.id === raw.projectId)) throw new NewIssueError('Ese proyecto de Linear ya no está activo.');
    linear.projectId = raw.projectId;
  }
  if (typeof raw.cycleId === 'string' && raw.cycleId) {
    if (!planning?.cycles.some((c) => c.id === raw.cycleId)) throw new NewIssueError('Ese ciclo de Linear ya terminó.');
    linear.cycleId = raw.cycleId;
  }
  return { ...parseNew(raw, apps), ...linear };
}

function parseNew(raw: Record<string, unknown>, apps: string[]): NewIssue {
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const body = typeof raw.body === 'string' ? raw.body.trim() : '';
  const after = (raw.after ?? 'none') as AfterCreate;
  if (!title) throw new NewIssueError('Falta el título.');
  if (title.length > TITLE_MAX) throw new NewIssueError(`El título pasa de ${TITLE_MAX} caracteres.`);
  if (body.length > BODY_MAX) throw new NewIssueError('La descripción es demasiado larga.');
  if (!['none', 'assign', 'spike', 'spec'].includes(after)) throw new NewIssueError('No sé qué hacer después de crearlo.');
  if (after !== 'spike' && after !== 'spec') return { title, body, after };
  const app = typeof raw.app === 'string' ? raw.app : '';
  if (!apps.includes(app))
    throw new NewIssueError(
      apps.length
        ? `/${after} necesita una de las aplicaciones del repositorio: ${apps.join(', ')}.`
        : `El repositorio no tiene ${APP_MANIFEST_FILE}: no hay aplicaciones para /${after}.`,
    );
  const instruction = typeof raw.instruction === 'string' ? raw.instruction.trim().replace(/\s+/g, ' ') : '';
  return { title, body, after, app, ...(instruction ? { instruction } : {}) };
}

// `delegate`: what hands the new issue to ronin. Without it (no database),
// it's assigned to ronin's account on GitHub, as before B5c.
export async function createFromDashboard(
  entry: RepoEntry,
  session: Session,
  issue: NewIssue,
  roninLogin: string,
  delegate?: (number: number) => Promise<void>,
  wake: Wake = async () => {},
): Promise<{ id: string; number: number; url: string }> {
  const created = await createIssue(session.token, entry.productRepo, {
    title: issue.title,
    body: issue.body,
    ...(issue.after === 'assign' && !delegate ? { assignees: [roninLogin] } : {}),
  });
  if (issue.after === 'assign' && delegate) await delegate(created.number);
  // A spec (#772) is asked for by the dashboard right after, as from the
  // issue's Acciones; a spike, here, the same way (items/actions/ask.ts).
  if (issue.after === 'spike') {
    await createCommand(getDb(), {
      repo: entry.productRepo,
      number: created.number,
      kind: 'spike',
      args: { app: issue.app, ...(issue.instruction ? { text: issue.instruction } : {}) },
      requestedBy: session.login,
      dedupeKey: `spike:${entry.productRepo}#${created.number}`,
    });
    await wake(entry.productRepo, [issueResource(created.number)], ['issue-commands']).catch((error) =>
      log.error(`tablero: no se pudo despertar #${created.number}; lo toma el próximo tick`, error),
    );
  }
  if (issue.projectId || issue.cycleId) {
    await withActiveRepo(entry, () =>
      queueLinearAssignment({
        number: created.number,
        ...(issue.projectId ? { projectId: issue.projectId } : {}),
        ...(issue.cycleId ? { cycleId: issue.cycleId } : {}),
      }),
    );
    applyLinearSoon(entry);
  }
  return { id: `${entry.productRepo}#${created.number}`, ...created };
}

// The workspace's tracker of a repo, as otherTracker gives it.
export interface WorkspaceTracker {
  db: Db;
  issues: IssuesIntegration;
}

// What the dashboard sends to retry a creation without making two: a key
// of its own per dialog. Without one, every call is a new issue.
export function creationKey(login: string, given: unknown): string {
  const key = typeof given === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(given) ? given : crypto.randomUUID();
  return `dashboard:new-issue:${login}:${key}`;
}

// The new issue in the workspace's tracker (Linear), made a work of the
// model: ronin's connection writes it, so its description says who asked
// for it. Then, if asked, delegated the way an issue of the tracker is from
// its page (tracker.ts); a spec the dashboard asks for right after (#772).
// `id` is the dashboard's (`<workspace>/ENG-12`).
export async function createInTracker(
  entry: RepoEntry,
  tracker: WorkspaceTracker,
  login: string,
  issue: NewIssue,
  key: string,
): Promise<{ id: string; key: string; url: string; workId: string }> {
  const repo = entry.productRepo;
  const planning = tracker.issues.capabilities.planning;
  const footer = `_Lo creó ${login} desde el tablero de ronin._`;
  const { id, work } = await createTrackerWork(
    tracker.db,
    repo,
    {
      title: issue.title,
      body: issue.body ? `${issue.body}\n\n${footer}` : footer,
      ...(planning && issue.projectId ? { projectId: issue.projectId } : {}),
      ...(planning && issue.cycleId ? { cycleId: issue.cycleId } : {}),
    },
    key,
    { origin: issue.after === 'spec' ? 'spec' : 'assigned', by: login },
  );

  if (issue.after === 'assign') {
    // Once: a retry finds it already delegated (or being worked).
    const { state } = await tracker.db.selectFrom('works').select('state').where('id', '=', id).executeTakeFirstOrThrow();
    if (state === 'new') await withActiveRepo(entry, () => modelWrites('dashboard').delegate(work.ref, login));
  }

  const { slug } = await tracker.db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .select('workspaces.slug')
    .where('projects.repo', '=', repo)
    .executeTakeFirstOrThrow();

  return { id: workItemId(work.key, slug), key: work.key, url: work.url, workId: id };
}
