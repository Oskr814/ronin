import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { issueResource } from '@platform/locks/locks.js';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { can } from '@domains/access/team.js';
import { visibleRepos } from '@domains/access/visible.js';
import { createGroup, getGroup, leaveGroup, takePreview } from '@domains/model/groups/store.js';
import type { NewGroup, WorkGroup } from '@domains/model/groups/types.js';
import { repoOfIssue } from '@domains/model/projects/repo.js';
import type { StoredProject } from '@domains/model/projects/store.js';
import { readProject, type ResolveIssues } from '@domains/model/projects/sync.js';
import { branchIdOf } from '@domains/model/stack.js';
import { launchOrderWorker } from '@domains/ordering/launch.js';
import { checkBase } from '../items/actions/branches.js';
import { checkRun, type AskedRun } from '../items/actions/run-choice.js';
import { itemActionFor, mayAct, type Person } from '../items/service/acts.js';
import type { Wake } from '../items/types.js';
import { projectViews, type ProjectIssueView, type ProjectView } from './view.js';

// Several of a project's issues delegated at once (#1146), from its page.
// They're read again in the tracker first: what changed since the person saw
// it stays out, and says why. Then each one is delegated as from its own
// page, in a group that holds them until their order is known.

// How the page showed it: what it's compared with.
export interface Seen {
  item: string;
  state: string;
  assignee: string | null;
}

export interface Left {
  item: string;
  key: string;
  why: string;
}

export interface Asked {
  items: Seen[];
  repo?: string;
  base?: string;
  run?: AskedRun;
  // The context left on each one, and what they say of the order.
  text: string;
  said: string;
}

const GONE = 'Ese proyecto ya no está en su tracker.';
// How many are delegated at the same time: each one is several calls to the tracker.
const AT_ONCE = 4;

// The project as its tracker has it now. Not from the last read: without the
// tracker nothing is delegated.
async function readNow(resolve: ResolveIssues, project: StoredProject): Promise<{ project: StoredProject; view: ProjectView }> {
  const now = await readProject(getDb(), resolve, project);
  const [view] = now ? await projectViews(getDb(), [now]) : [];
  if (!now || !view) throw new DomainError(GONE, { status: 404 });

  return { project: now, view };
}

// Why one of them isn't delegated now, or null.
function changeOf(seen: Seen, now: ProjectIssueView | undefined): string | null {
  if (!now) return 'Ya no está aquí';
  if (now.done) return 'Se completó';
  if (!now.open) return 'Se cerró';
  if (now.delegated) return 'Alguien ya lo delegó';
  const change = now.changes.find((c) => c.state === 'open' || c.state === 'draft');
  if (change) return `Tiene un cambio abierto${change.number === null ? '' : ` (#${change.number})`}`;
  if ((now.assignee ?? null) !== seen.assignee) return now.assignee ? `Ahora está a nombre de ${now.assignee}` : 'Quedó sin asignar';
  if (now.state !== seen.state) return `Pasó a «${now.state}»`;

  return null;
}

function split(view: ProjectView, items: Seen[], repo: string): { going: ProjectIssueView[]; changed: Left[] } {
  const going: ProjectIssueView[] = [];
  const changed: Left[] = [];
  for (const seen of items) {
    const now = view.issues.find((i) => i.item === seen.item);
    // On GitHub an issue is of its repo; one already imported, of the one it was imported in.
    const own = view.tracker === 'github' ? /^(.+)#\d+$/.exec(now?.key ?? '')?.[1] : now?.repo;
    const why = changeOf(seen, now) ?? (own && own.toLowerCase() !== repo.toLowerCase() ? `Es de ${own}: se delega desde su página` : null);
    if (why || !now) changed.push({ item: seen.item, key: now?.key ?? seen.item.replace(/^[^/]*\/(?!.*#)/, ''), why: why ?? '' });
    else going.push(now);
  }

  return { going, changed };
}

// The repos they can be worked on in: the workspace's the person may act in,
// and the one its other issues are in. On GitHub, the project's.
async function reposFor(person: Person, project: StoredProject, view: ProjectView, items: Seen[]): Promise<{ repos: string[]; repo?: string }> {
  if (view.tracker === 'github') return { repos: [project.repo], repo: project.repo };

  const rows = await getDb().selectFrom('projects').select('repo').where('workspace_id', '=', project.workspaceId).orderBy('repo').execute();
  const mine = new Set((await visibleRepos(person.access)).map((r) => r.productRepo));
  const repos = rows.map((r) => r.repo).filter((repo) => mine.has(repo) && can(person.access, repo, 'acciones'));
  if (repos.length <= 1) return { repos, ...(repos[0] ? { repo: repos[0] } : {}) };

  const imported = view.issues.find((i) => i.repo && items.some((s) => s.item === i.item))?.repo;
  const first = project.children[0];
  const repo = imported ?? (first ? await repoOfIssue(getDb(), first.ref, repos) : null);

  return { repos, ...(repo && repos.includes(repo) ? { repo } : {}) };
}

export async function checkItems(person: Person, resolve: ResolveIssues, project: StoredProject, items: Seen[], asked?: string) {
  mayAct(person, project.repo);
  const { project: now, view } = await readNow(resolve, project);
  const where = await reposFor(person, now, view, items);

  return { changed: split(view, items, asked ?? where.repo ?? project.repo).changed, ...where };
}

async function entryFor(person: Person, project: StoredProject, view: ProjectView, asked: Asked): Promise<RepoEntry> {
  const { repos, repo } = await reposFor(person, project, view, asked.items);
  const wanted = asked.repo ?? repo;
  if (!wanted) throw new DomainError(`Falta en qué repositorio se trabajan. Puede ser ${repos.join(', ')}.`);
  if (!repos.includes(wanted)) throw new DomainError(`${wanted} no es un repositorio de ese workspace.`);
  mayAct(person, wanted);
  const entry = (await visibleRepos(person.access)).find((r) => r.productRepo === wanted);
  if (!entry) throw new DomainError(`${wanted} no es un repositorio de ese workspace.`);

  return entry;
}

const idsOf = (project: StoredProject, issues: Array<{ key: string }>) =>
  issues.flatMap((i) => {
    const child = project.children.find((c) => c.key === i.key);

    return child ? [{ externalId: child.ref.id, key: i.key }] : [];
  });

async function newGroup(resolve: ResolveIssues, project: StoredProject, person: Person, entry: RepoEntry, going: ProjectIssueView[], said: string) {
  const { projects } = await resolve(project.connectionId);
  const blockers = (await projects?.blockers({ connectionId: project.connectionId, kind: 'project', id: project.externalId })) ?? [];

  return {
    projectId: project.id,
    connectionId: project.connectionId,
    repo: entry.productRepo,
    by: person.session.login,
    said: said.trim(),
    items: idsOf(project, going),
    blockers,
  } satisfies Omit<NewGroup, 'preview'>;
}

// The order read before delegating: it holds nothing, and it's the group's
// if the same ones are delegated.
export async function previewOrder(person: Person, resolve: ResolveIssues, project: StoredProject, asked: Asked): Promise<{ number: number }> {
  const { project: now, view } = await readNow(resolve, project);
  const entry = await entryFor(person, now, view, asked);
  const { going } = split(view, asked.items, entry.productRepo);
  if (going.length < 2) throw new DomainError('Hacen falta al menos dos para ver su orden.');

  const number = await createGroup(getDb(), { ...(await newGroup(resolve, now, person, entry, going, asked.said)), preview: true });
  await launchOrderWorker(number);

  return { number };
}

export async function delegateItems(person: Person, resolve: ResolveIssues, project: StoredProject, asked: Asked, wake?: Wake) {
  const { project: now, view } = await readNow(resolve, project);
  const entry = await entryFor(person, now, view, asked);
  const { going, changed } = split(view, asked.items, entry.productRepo);
  if (!going.length) return { done: 0, failed: changed };

  // Refused before anything is delegated, not once per issue.
  await Promise.all([checkBase(entry, asked.base), checkRun(entry.productRepo, asked.run)]);

  const db = getDb();
  const group = await newGroup(resolve, now, person, entry, going, asked.said);
  const taken = group.items.length > 1 ? await takePreview(db, { ...group, preview: false }) : null;
  const number = taken ?? (await createGroup(db, { ...group, preview: false }));

  const failed = [...changed];
  const delegate = async (issue: ProjectIssueView) => {
    try {
      // Without waking its run: the group's order goes first.
      await itemActionFor(person, issue.item, {
        action: 'assign',
        ...(asked.text.trim() ? { text: asked.text } : {}),
        ...(view.tracker === 'github' ? {} : { repo: entry.productRepo }),
        ...(asked.base ? { base: asked.base } : {}),
        ...(asked.run ? { run: asked.run } : {}),
      });
    } catch (error) {
      log.error(`tablero: no se pudo delegar ${issue.key} con los demás`, error);
      failed.push({ item: issue.item, key: issue.key, why: error instanceof DomainError ? error.message : 'No se pudo delegar. Se puede volver a intentar.' });
    }
  };
  for (let i = 0; i < going.length; i += AT_ONCE) await Promise.all(going.slice(i, i + AT_ONCE).map(delegate));

  const left = new Set(failed.map((f) => f.item));
  await leaveGroup(
    db,
    number,
    idsOf(
      now,
      going.filter((i) => left.has(i.item)),
    ).map((i) => i.externalId),
  );

  const made = await getGroup(db, number);
  if (made?.state === 'ready') await wakeGroup(made, wake);
  else if (made && taken === null) await launchOrderWorker(number);

  return { done: going.length - (failed.length - changed.length), failed };
}

// The ones that don't wait start now, and not on the next tick.
export async function wakeGroup(group: Pick<WorkGroup, 'repo' | 'items'>, wake?: Wake): Promise<void> {
  await wake?.(
    group.repo,
    group.items.map((i) => issueResource(branchIdOf(i.key))),
    ['assign', 'issues'],
  ).catch((error: unknown) => log.error(`tablero: no se pudieron arrancar los issues delegados en ${group.repo}; los toma el próximo tick`, error));
}
