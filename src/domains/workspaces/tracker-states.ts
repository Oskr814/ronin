import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import type { WorkState } from '@platform/db/schema.js';
import { stateMapOf, WORK_STATES, type StateMap, type TrackerStatuses } from '@platform/integrations/contract/states.js';
import { fetchTransport as jiraTransport, JiraClient } from '@platform/integrations/jira/client.js';
import { openedJira } from '@platform/integrations/jira/credential.js';
import { JiraIssues } from '@platform/integrations/jira/issues.js';
import { fetchTransport as linearTransport, LinearClient } from '@platform/integrations/linear/client.js';
import { LinearIssues } from '@platform/integrations/linear/issues.js';
import { openCredential, workspaceBySlug, type Querier } from '@platform/integrations/registry/credentials.js';
import { recordEvent } from '@domains/model/work/events.js';
import { record, SettingsError } from './settings.js';
import { jiraScopeOf } from './jira.js';
import { scopeOf as linearScopeOf } from './linear.js';

// Which of the tracker's statuses shows each of ronin's states (#1022),
// admins only: JIRA's project's, Linear's team's. The mapping lives in the
// connection's config (`issues.states`), as one connection serves one
// project or team; without one, each integration decides on its own
// (contract/states.ts).
//   POST /api/settings/integrations/{jira,linear}/states?workspace=       { connection, states }: null goes back to ronin's
//   POST /api/settings/integrations/{jira,linear}/states/read?workspace=  { connection }: reads the statuses again

export type Tracker = 'jira' | 'linear';

// What Ajustes shows: the statuses, the mapping that does what the
// integration does on its own, the one saved (null without one), and when
// the statuses were read.
export interface StatesView extends TrackerStatuses {
  map: StateMap | null;
  readAt: string;
}

// Read every ten minutes at most, or when an admin asks again.
const READ_TTL_MS = 10 * 60_000;
const reads = new Map<string, { at: number; value: Promise<TrackerStatuses> }>();

const NAMES: Record<Tracker, string> = { jira: 'JIRA', linear: 'Linear' };
const STATE_NAMES: Record<WorkState, string> = {
  new: 'Nuevo',
  ready: 'Listo',
  in_progress: 'En curso',
  in_review: 'En revisión',
  done: 'Hecho',
  discarded: 'Descartado',
};

async function connectionRow(db: Querier, tracker: Tracker, id: string) {
  return db
    .selectFrom('connections')
    .select(['id', 'config', 'credential_sealed'])
    .where('id', '=', id)
    .where('integration', '=', tracker)
    .where('disabled_at', 'is', null)
    .executeTakeFirst();
}

type Row = NonNullable<Awaited<ReturnType<typeof connectionRow>>>;

// The adapter that reads the statuses, with the connection's credential; null without one.
function reader(tracker: Tracker, row: Row, scope: string): { statuses(): Promise<TrackerStatuses> } | null {
  const opened = openCredential(row.credential_sealed, config.connectionsKey);
  if (!opened) return null;

  if (tracker === 'linear')
    return new LinearIssues({ connectionId: row.id, client: new LinearClient(linearTransport(opened)), profile: 'personal', identity: null, teamId: scope });

  const credential = openedJira(opened);

  return credential
    ? new JiraIssues({
        connectionId: row.id,
        client: new JiraClient(jiraTransport(credential)),
        site: credential.site,
        project: scope,
        profile: 'personal',
        identity: null,
      })
    : null;
}

// The statuses of the connection's project or team, and its mapping. Null
// without a credential, or when the tracker doesn't answer.
export async function trackerStates(
  db: Querier,
  tracker: Tracker,
  connectionId: string,
  scope: string,
  opts: { fresh?: boolean } = {},
): Promise<StatesView | null> {
  const row = await connectionRow(db, tracker, connectionId);
  const read = row && reader(tracker, row, scope);
  if (!row || !read) return null;

  const key = `${tracker}:${connectionId}:${scope}`;
  let had = reads.get(key);
  if (opts.fresh || !had || Date.now() - had.at >= READ_TTL_MS) {
    had = { at: Date.now(), value: read.statuses() };
    reads.set(key, had);
  }

  const kept = had;
  const statuses = await kept.value.catch(() => {
    if (reads.get(key) === kept) reads.delete(key);
    return null;
  });
  if (!statuses) return null;

  const issues = (row.config.issues ?? {}) as Record<string, unknown>;

  return { ...statuses, map: stateMapOf(issues.states), readAt: new Date(kept.at).toISOString() };
}

// The workspace's connection and its project or team, for `tracker`; it has to be `connection`.
async function scopeOf(db: Querier, tracker: Tracker, body: Record<string, unknown>, slug?: string | null) {
  const workspace = await workspaceBySlug(db, slug);
  if (!workspace) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });

  const raw = (await db.selectFrom('workspaces').select('issues_scope').where('id', '=', workspace.id).executeTakeFirstOrThrow()).issues_scope;
  const jira = tracker === 'jira' ? jiraScopeOf(raw) : null;
  const linear = tracker === 'linear' ? linearScopeOf(raw) : null;
  const scope = jira ? { connectionId: jira.connectionId, key: jira.projectKey } : linear ? { connectionId: linear.connectionId, key: linear.teamId } : null;
  const what = tracker === 'jira' ? 'el proyecto de JIRA' : 'el equipo de Linear';
  if (!scope || scope.connectionId !== body.connection) throw new SettingsError(`falta elegir ${what} de este workspace`, { status: 409 });

  return { workspace, scope };
}

// Reads the statuses again: «Volver a leer».
export async function rereadTrackerStates(tracker: Tracker, body: Record<string, unknown>, slug?: string | null): Promise<void> {
  const db = getDb();
  const { scope } = await scopeOf(db, tracker, body, slug);

  const view = await trackerStates(db, tracker, scope.connectionId, scope.key, { fresh: true });
  if (!view) throw new SettingsError(`${NAMES[tracker]} no respondió con sus estados`, { status: 502 });
}

// Saves the mapping, each status one of the tracker's; null takes it out,
// and the integration goes back to deciding on its own.
export async function setTrackerStates(login: string, tracker: Tracker, body: Record<string, unknown>, slug?: string | null): Promise<void> {
  const db = getDb();
  const { workspace, scope } = await scopeOf(db, tracker, body, slug);

  const row = await connectionRow(db, tracker, scope.connectionId);
  const view = await trackerStates(db, tracker, scope.connectionId, scope.key);
  if (!row || !view) throw new SettingsError(`${NAMES[tracker]} no respondió con sus estados`, { status: 502 });

  const map = body.states === null ? null : stateMapOf(body.states);
  if (body.states !== null && !map) throw new SettingsError('faltan los estados');

  const known = new Set(view.statuses.map((s) => s.id));
  if (map && Object.values(map).some((ids) => ids.some((id) => !known.has(id))))
    throw new SettingsError(`ese estado ya no está en ${NAMES[tracker]}: vuelve a leer los estados`, { status: 422 });

  const { states: _before, ...rest } = (row.config.issues ?? {}) as Record<string, unknown>;
  const issues = map ? { ...rest, states: map } : rest;
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('connections')
      .set({ config: JSON.stringify({ ...row.config, issues }) })
      .where('id', '=', row.id)
      .execute();
    await recordEvent(
      trx,
      { source: 'integrations', connectionId: row.id },
      { entity: { type: 'connection', id: row.id }, kind: 'connection.states', payload: { by: login, states: map } },
    );
  });

  const [from, to] = changed(view, view.map ?? view.suggested, map ?? view.suggested);
  const where = `${NAMES[tracker]} · estados`;
  await record({
    login,
    what: workspace.slug === 'default' ? `Integraciones · ${where}` : `Integraciones · ${workspace.name} · ${where}`,
    from: view.map ? from || 'sin cambios' : 'los que elige ronin',
    to: map ? to || 'sin cambios' : 'los que elige ronin',
  });
}

// The rows that changed, before and after: «En revisión: Code review, QA».
function changed(view: TrackerStatuses, before: StateMap, after: StateMap): [string, string] {
  const name = new Map(view.statuses.map((s) => [s.id, s.name]));
  const row = (map: StateMap, state: WorkState) => `${STATE_NAMES[state]}: ${(map[state] ?? []).map((id) => name.get(id) ?? id).join(', ') || 'ninguno'}`;
  const rows = WORK_STATES.filter((s) => (before[s] ?? []).join() !== (after[s] ?? []).join());

  return [rows.map((s) => row(before, s)).join(' · '), rows.map((s) => row(after, s)).join(' · ')];
}
