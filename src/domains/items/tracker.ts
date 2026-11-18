import type { RepoEntry } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { adoptTrackerWork } from '@domains/model/tracker-work.js';
import { createCommand, type Command } from '@platform/commands/store.js';
import { modelWrites } from '@domains/model/writes.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { ActionError } from './actions.js';

// The issues of a workspace's tracker that ronin can be handed (#501, B6d):
// a Linear team's open issues that the model doesn't have, in the sidebar,
// each delegated to one of the workspace's repos. GitHub Issues isn't here:
// its issues are already listed by repo.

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
}

// How many of the team's open issues the sidebar shows.
const SHOWN = 50;

// The workspaces whose issues are another tracker's, among the repos the person can act on.
export async function trackerQueues(repos: RepoEntry[]): Promise<TrackerQueue[]> {
  const db = getDb();
  if (!db) return [];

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
    const team = (row.issues_scope as { linear?: { teamKey?: string } } | null)?.linear?.teamKey;
    const queue = bySlug.get(row.slug) ?? { name: row.name, connectionId: row.connectionId, label: team ? `Linear · ${team}` : row.integration, repos: [] };
    queue.repos.push(row.repo);
    bySlug.set(row.slug, queue);
  }

  const queues = await Promise.all(
    [...bySlug.entries()].map(async ([workspace, q]): Promise<TrackerQueue | null> => {
      try {
        const issues = await connectionRegistry().resolve(q.connectionId, 'issues');
        if (!issues.openWorks) return null;
        const open = await issues.openWorks({ first: SHOWN });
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
          issues: open.filter((w) => !known.has(w.ref.id)).map(issueOf),
        };
      } catch (error) {
        log.error(`tablero: no se pudieron leer los issues de ${q.label}`, error);
        return { workspace, name: q.name, label: q.label, repos: q.repos, issues: [] };
      }
    }),
  );

  return queues.filter((q): q is TrackerQueue => q !== null);
}

const issueOf = (w: ExternalWork): TrackerIssue => ({ id: w.ref.id, key: w.key, title: w.title, url: w.url, updatedAt: w.updatedAt.toISOString() });

// Delegates one of the workspace's tracker issues to ronin in `repo`: its
// work is made in that repo's project, ready, as `login`. Returns its key.
export async function delegateTrackerIssue(entry: RepoEntry, workspace: string, issueId: string, login: string): Promise<{ key: string; workId: string }> {
  const db = getDb();
  if (!db) throw new ActionError('Para delegar hace falta la base de datos.');

  const ext = await trackerIssue(entry, workspace, issueId);
  const { id } = await adoptTrackerWork(db, entry.productRepo, ext, login);
  await withActiveRepo(entry, () => modelWrites('dashboard').delegate(ext.ref, login));
  log.info(`tablero: ${login} le delegó ${ext.key} a ronin, en ${entry.productRepo}`);

  return { key: ext.key, workId: id };
}

// A /spec of one of the workspace's tracker issues, for `repo` (#501, B7c):
// its work is made in that repo's project as a spec's (origin spec, not
// delegated: the spec PR is what's approved), and the /spec waits as a
// command on the work, which the tick takes like one on a GitHub issue.
// Asking it again while it waits or runs gives the same command.
export async function specTrackerIssue(
  entry: RepoEntry,
  workspace: string,
  issueId: string,
  login: string,
  ask: { app: string; text?: string },
): Promise<{ key: string; workId: string; command: Command; existing: boolean }> {
  const db = getDb();
  if (!db) throw new ActionError('Para pedir un spec hace falta la base de datos.');

  const ext = await trackerIssue(entry, workspace, issueId);
  const { id } = await adoptTrackerWork(db, entry.productRepo, ext, login, { origin: 'spec' });
  const { command, existing } = await createCommand(db, {
    repo: entry.productRepo,
    workId: id,
    kind: 'spec',
    args: { app: ask.app, ...(ask.text ? { text: ask.text } : {}) },
    requestedBy: login,
    dedupeKey: `spec:work:${id}`,
  });
  log.info(`tablero: ${login} pidió un spec de ${ext.key}, en ${entry.productRepo} (comando ${command.id})`);

  return { key: ext.key, workId: id, command, existing };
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
  if (!db) throw new ActionError('Para pedir una exploración hace falta la base de datos.');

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
async function trackerIssue(entry: RepoEntry, workspace: string, issueId: string): Promise<ExternalWork> {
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

  return ext;
}
