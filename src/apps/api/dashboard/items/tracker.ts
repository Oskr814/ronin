import type { RepoEntry } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { ExternalWork, WorkType } from '@platform/integrations/contract/issues.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { adoptTrackerWork } from '@domains/model/tracker-work.js';
import { createCommand, type Command } from '@platform/commands/store.js';
import { delegateWork } from '@domains/model/resume.js';
import { modelWrites } from '@domains/model/writes.js';
import { repoOfIssue } from '@domains/model/projects/repo.js';
import type { RunChoice } from '@domains/model/work-run.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { ActionError, type ActionView } from './actions.js';
import type { WorkItemRef } from './types.js';

// The issues of a workspace's tracker that ronin can be handed (#501, B6d):
// the open issues of a Linear team or a JIRA project assigned to the
// connection's account (ronin's, or the token owner's in a local install)
// that the model doesn't have, in the sidebar, each delegated to one of the
// workspace's repos. Any other is opened by its key, read from the tracker.
// GitHub Issues isn't here: its issues are already listed by repo.

export interface TrackerIssue {
  id: string;
  key: string;
  title: string;
  url: string;
  updatedAt: string;
}

export interface TrackerQueue {
  workspace: string;
  name: string;
  // Who the issues are of: "Linear · ENG".
  label: string;
  // The workspace's repos the person can delegate to.
  repos: string[];
  issues: TrackerIssue[];
  // What a new issue can be created as (#1022), where the tracker has types.
  types?: WorkType[];
}

// How many of the assigned open issues the sidebar shows.
const SHOWN = 50;

// The workspaces whose issues are another tracker's, among the repos the person can act on.
export async function trackerQueues(repos: RepoEntry[]): Promise<TrackerQueue[]> {
  return (await readQueues(repos)).map(({ connectionId: _, ...queue }) => queue);
}

// One of those issues by its key, for its page (#699): where it'd be
// delegated, and its issue in the tracker. Null when the model has it
// already, or it isn't the person's to see. A closed one can only be imported (#1292).
// `repo`: the only one there is, or the one its project is worked on in; none when nothing says which.
export async function pendingTrackerIssue(
  repos: RepoEntry[],
  workspace: string,
  key: string,
): Promise<{ tracker: ExternalRef; key: string; repos: string[]; repo?: string; closed: boolean } | null> {
  const queue = (await readQueues(repos)).find((q) => q.workspace === workspace);
  if (!queue) return null;
  const listed = queue.issues.find((i) => i.key === key);
  const found = listed ? { ...listed, closed: false } : await searchByKey(queue.connectionId, key);
  if (!found) return null;

  const tracker: ExternalRef = { connectionId: queue.connectionId, kind: 'work', id: found.id };
  const repo = queue.repos.length === 1 ? queue.repos[0] : await repoOfIssue(getDb(), tracker, queue.repos);

  return { tracker, key: found.key, repos: queue.repos, ...(repo ? { repo } : {}), closed: found.closed };
}

// One not in the sidebar (not assigned, or past the first ones): by its key,
// in the tracker, if the model doesn't have it.
async function searchByKey(connectionId: string, key: string): Promise<(TrackerIssue & { closed: boolean }) | null> {
  const issues = await connectionRegistry().resolve(connectionId, 'issues');
  const found = (await issues.search(key, { first: 5 })).find((w) => w.key.toLowerCase() === key.toLowerCase());
  if (!found) return null;
  const had = await getDb()
    .selectFrom('external_refs')
    .select('id')
    .where('entity_type', '=', 'work')
    .where('connection_id', '=', connectionId)
    .where('external_id', '=', found.ref.id)
    .executeTakeFirst();

  return had ? null : { ...issueOf(found), closed: found.status === 'closed' };
}

// The repo its page is in: its project's or, with none known, its
// workspace's first; and among those, one the person can act in, so its
// Acciones don't depend on a repo it may not be done in. `repo`, the one
// Delegar starts on, only if they can act there.
export function pageRepo(found: { repos: string[]; repo?: string }, canAct: (repo: string) => boolean): { own: string; repo?: string } {
  const { repos, repo } = found;
  if (repo && canAct(repo)) return { own: repo, repo };

  return { own: repos.find(canAct) ?? repo ?? repos[0]! };
}

// The repo it's done in: the one picked, or its page's. Delegated with
// several and nothing saying which, it's refused: never the first one.
export function pendingRepo(
  ref: Pick<WorkItemRef, 'key'> & { pending: NonNullable<WorkItemRef['pending']> },
  asked: { action: string; repo?: string },
  own: string,
) {
  const { repos, repo } = ref.pending;
  if (asked.action === 'assign' && !asked.repo && !repo && repos.length > 1)
    throw new ActionError(`Falta en qué repositorio se trabaja ${ref.key}. Puede ser ${repos.join(', ')}.`);

  return asked.repo ?? own;
}

// What's done with one of them from its page (#699): delegated, a spec or
// an exploration asked, as the person, in `entry` (one of its workspace's
// repos). The work enters the model, and its page is the work's from then on.
export async function runPendingAction(
  entry: RepoEntry,
  ref: WorkItemRef & { pending: NonNullable<WorkItemRef['pending']> },
  login: string,
  action: Pick<ActionView, 'id'>,
  ask: { app?: string; text?: string; base?: string; run?: RunChoice },
): Promise<{ key: string; workId: string; command?: Command; existing?: boolean }> {
  const { workspace } = ref.pending;
  const done =
    action.id === 'assign'
      ? await delegateTrackerIssue(entry, workspace, ref.tracker.id, login, { base: ask.base, run: ask.run, context: ask.text })
      : action.id === 'explore' && ask.app
        ? await exploreTrackerIssue(entry, workspace, ref.tracker.id, login, { app: ask.app, ...(ask.text ? { text: ask.text } : {}) })
        : null;
  if (!done) throw new ActionError('Esa acción no está disponible para este ítem ahora.');
  return done;
}

// A connection's open issues, read again after a while: the sidebar reads
// them every minute, and an issue's page as often as it reads its detail.
const OPEN_TTL_MS = 20_000;
const openRead = new Map<string, { at: number; works: Promise<ExternalWork[]> }>();

function openWorksOf(connectionId: string, read: () => Promise<ExternalWork[]>): Promise<ExternalWork[]> {
  const had = openRead.get(connectionId);
  if (had && Date.now() - had.at < OPEN_TTL_MS) return had.works;
  const works = read();
  openRead.set(connectionId, { at: Date.now(), works });
  works.catch(() => openRead.delete(connectionId));
  return works;
}

// Delegated, or asked for: read again.
export function forgetOpen(connectionId?: string): void {
  if (connectionId) openRead.delete(connectionId);
  else openRead.clear();
}

async function readQueues(repos: RepoEntry[]): Promise<Array<TrackerQueue & { connectionId: string }>> {
  const db = getDb();

  const rows = await db
    .selectFrom('workspaces')
    .innerJoin('connections', 'connections.id', 'workspaces.issues_connection_id')
    .innerJoin('projects', 'projects.workspace_id', 'workspaces.id')
    .select(['workspaces.slug', 'workspaces.name', 'workspaces.issues_scope', 'connections.id as connectionId', 'connections.integration', 'projects.repo'])
    .where('connections.integration', '!=', 'github')
    .where('connections.disabled_at', 'is', null)
    .orderBy('workspaces.id')
    .orderBy('projects.repo')
    .execute();
  const mine = new Set(repos.map((r) => r.productRepo));
  const bySlug = new Map<string, { name: string; connectionId: string; label: string; repos: string[] }>();
  for (const row of rows) {
    if (!mine.has(row.repo)) continue;
    const queue = bySlug.get(row.slug) ?? { name: row.name, connectionId: row.connectionId, label: queueLabel(row.integration, row.issues_scope), repos: [] };
    queue.repos.push(row.repo);
    bySlug.set(row.slug, queue);
  }

  const queues = await Promise.all(
    [...bySlug.entries()].map(async ([workspace, q]): Promise<(TrackerQueue & { connectionId: string }) | null> => {
      try {
        const issues = await connectionRegistry().resolve(q.connectionId, 'issues');
        const [open, types] = await Promise.all([
          openWorksOf(q.connectionId, () => issues.assigned({ first: SHOWN })),
          issues.workTypes?.().catch((error: unknown) => {
            log.error(`tablero: no se pudieron leer los tipos de ${q.label}`, error);
            return undefined;
          }),
        ]);
        // The ones the model has are already listed by their repo.
        const had = open.length
          ? await db
              .selectFrom('external_refs')
              .select('external_id')
              .where('entity_type', '=', 'work')
              .where('connection_id', '=', q.connectionId)
              .where(
                'external_id',
                'in',
                open.map((w) => w.ref.id),
              )
              .execute()
          : [];
        const known = new Set(had.map((r) => r.external_id));
        return {
          workspace,
          name: q.name,
          label: q.label,
          repos: q.repos,
          connectionId: q.connectionId,
          issues: open.filter((w) => !known.has(w.ref.id)).map(issueOf),
          ...(types?.length ? { types } : {}),
        };
      } catch (error) {
        log.error(`tablero: no se pudieron leer los issues de ${q.label}`, error);
        return { workspace, name: q.name, label: q.label, repos: q.repos, connectionId: q.connectionId, issues: [] };
      }
    }),
  );

  return queues.filter((q) => q !== null);
}

const issueOf = (w: ExternalWork): TrackerIssue => ({ id: w.ref.id, key: w.key, title: w.title, url: w.url, updatedAt: w.updatedAt.toISOString() });

// Delegates one of the workspace's tracker issues to ronin in `repo`: its
// work is made in that repo's project, ready, as `login`, starting from
// `base` when it's given (#1040), with the `context` the person confirmed. Returns its key.
export async function delegateTrackerIssue(
  entry: RepoEntry,
  workspace: string,
  issueId: string,
  login: string,
  { base, run, context }: { base?: string; run?: RunChoice; context?: string } = {},
): Promise<{ key: string; workId: string }> {
  const db = getDb();

  const ext = await trackerIssue(entry, workspace, issueId);
  const { id } = await adoptTrackerWork(db, entry.productRepo, ext, login);
  await withActiveRepo(entry, () => delegateWork(db, modelWrites('dashboard'), entry.productRepo, ext.ref, login, { base, run, context }));
  log.info(`tablero: ${login} le delegó ${ext.key} a ronin, en ${entry.productRepo}${base ? `, sobre ${base}` : ''}`);

  return { key: ext.key, workId: id };
}

// An /explore on one of the tracker's issues (#501, B7e), from the sidebar:
// its work enters the model without delegating it, and the request waits as
// a command of the work for the tick to start the exploration, with what
// the issue asks for as its focus. `text`: what to look at besides.
export async function exploreTrackerIssue(
  entry: RepoEntry,
  workspace: string,
  issueId: string,
  login: string,
  ask: { app: string; text?: string },
): Promise<{ key: string; workId: string; command: Command; existing: boolean }> {
  const db = getDb();

  const ext = await trackerIssue(entry, workspace, issueId);
  const { id } = await adoptTrackerWork(db, entry.productRepo, ext, login);
  const { command, existing } = await createCommand(db, {
    repo: entry.productRepo,
    workId: id,
    kind: 'explore',
    args: { app: ask.app, ...(ask.text ? { text: ask.text } : {}) },
    requestedBy: login,
    dedupeKey: `explore:work:${id}`,
  });
  log.info(`tablero: ${login} pidió explorar ${ask.app} con foco en ${ext.key}, en ${entry.productRepo} (comando ${command.id})`);

  return { key: ext.key, workId: id, command, existing };
}

// One of the workspace's tracker issues, open, for one of its repos.
export async function trackerIssue(entry: RepoEntry, workspace: string, issueId: string): Promise<ExternalWork> {
  const db = getDb()!;
  const row = await db
    .selectFrom('workspaces')
    .innerJoin('projects', 'projects.workspace_id', 'workspaces.id')
    .select('workspaces.issues_connection_id')
    .where('workspaces.slug', '=', workspace)
    .where('projects.repo', '=', entry.productRepo)
    .executeTakeFirst();
  if (!row?.issues_connection_id) throw new ActionError(`${entry.productRepo} no es de ese workspace, o el workspace no tiene una integración de issues.`);

  const issues = await connectionRegistry().resolve(row.issues_connection_id, 'issues');
  const ext = await issues.get({ connectionId: row.issues_connection_id, kind: 'work', id: issueId });
  if (ext.status === 'closed') throw new ActionError(`${ext.key} está cerrado en su tracker.`);
  // It's the model's from here: it leaves the list at once.
  forgetOpen(row.issues_connection_id);

  return ext;
}

// The tracker and its scope: «Linear · ENG», «JIRA · APP».
export function queueLabel(integration: string, scope: unknown): string {
  const s = scope as { linear?: { teamKey?: string }; jira?: { projectKey?: string } } | null;
  if (integration === 'linear' && s?.linear?.teamKey) return `Linear · ${s.linear.teamKey}`;
  if (integration === 'jira' && s?.jira?.projectKey) return `JIRA · ${s.jira.projectKey}`;

  return integration;
}
