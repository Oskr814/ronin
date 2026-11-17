import { sql } from 'kysely';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { workspacesReadiness, type Querier } from '@platform/integrations/registry/credentials.js';
import { createWorkspace, deleteWorkspace, listWorkspaces, moveRepo, renameWorkspace, setWorkspaceAgent, WorkspaceError } from '@domains/model/workspaces.js';
import { forgetReadiness } from '../items/service.js';
import { record, SettingsError } from './settings.js';

// Ajustes → Workspaces (#501, the plan of 15 Nov), admins only, also in
// personal mode: the workspaces of the installation, their repos and their
// agents, and what each still needs before ronin works in it. Each one's
// integrations are in Integraciones (`?workspace=<slug>`). Every change
// goes to the Registro, and to the model's events with who.

const WHAT = 'Workspaces';

const needDb = (): Querier => {
  const db = getDb();
  if (!db) throw new SettingsError('los workspaces viven en la base de datos: hace falta DATABASE_URL', { status: 409 });
  return db;
};

// The model's words, as the dashboard's errors.
async function run<T>(change: () => Promise<T>): Promise<T> {
  try {
    return await change();
  } catch (error) {
    if (error instanceof WorkspaceError) throw new SettingsError(error.message, { status: error.status });
    throw error;
  }
}

export async function workspacesView(): Promise<unknown> {
  const db = getDb();
  if (!db) return { db: false, workspaces: [] };

  const [workspaces, states, agents] = await Promise.all([
    listWorkspaces(db),
    workspacesReadiness(db, config.connectionsKey),
    db
      .selectFrom('connections')
      .select(['id', 'name', sql<string | null>`config->>'account'`.as('account')])
      .where(sql<boolean>`'agent' = any(roles)`)
      .where('disabled_at', 'is', null)
      .orderBy('name')
      .execute(),
  ]);
  return {
    db: true,
    workspaces: workspaces.map((w) => {
      const state = states.find((s) => s.slug === w.slug);
      // One without repos has nothing to work on: nothing is missing yet.
      return { ...w, ready: state?.ready ?? null, missing: state?.missing ?? [] };
    }),
    // The installation's agents, to add to a workspace.
    agents,
  };
}

export async function addWorkspace(login: string, body: Record<string, unknown>): Promise<unknown> {
  const db = needDb();
  await run(() => createWorkspace(db, { name: body.name, slug: body.slug }, login));
  await record({ login, what: `${WHAT} · ${String(body.name).trim()}`, from: 'no existía', to: `creado (${String(body.slug)})` });
  return workspacesView();
}

export async function editWorkspace(login: string, slug: string, body: Record<string, unknown>): Promise<unknown> {
  const db = needDb();
  const before = (await listWorkspaces(db)).find((w) => w.slug === slug);
  await run(() => renameWorkspace(db, slug, body.name, login));
  forgetReadiness();
  await record({ login, what: `${WHAT} · ${slug} · nombre`, from: before?.name ?? '', to: String(body.name).trim() });
  return workspacesView();
}

export async function removeWorkspace(login: string, slug: string): Promise<unknown> {
  const db = needDb();
  const before = (await listWorkspaces(db)).find((w) => w.slug === slug);
  await run(() => deleteWorkspace(db, slug, login));
  await record({ login, what: `${WHAT} · ${before?.name ?? slug}`, from: 'existía', to: 'borrado' });
  return workspacesView();
}

// Says how many of the repo's works are still going: they go on in the new workspace.
export async function moveRepoTo(login: string, slug: string, body: Record<string, unknown>): Promise<unknown> {
  const db = needDb();
  const repo = typeof body.repo === 'string' ? body.repo.trim() : '';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new SettingsError('el repositorio va como owner/nombre');
  const from = (await listWorkspaces(db)).find((w) => w.repos.includes(repo));
  const { moved, active } = await run(() => moveRepo(db, repo, slug, login));
  if (moved) {
    forgetReadiness();
    await record({ login, what: `${WHAT} · ${repo}`, from: from?.name ?? '', to: (await listWorkspaces(db)).find((w) => w.slug === slug)?.name ?? slug });
  }
  return { ...((await workspacesView()) as object), moved: { repo, active } };
}

export async function workspaceAgent(login: string, slug: string, body: Record<string, unknown>): Promise<unknown> {
  const db = needDb();
  const connection = typeof body.connection === 'string' ? body.connection : '';
  if (!/^\d+$/.test(connection)) throw new SettingsError('falta qué agente');
  const on = body.on !== false;
  const changed = await run(() => setWorkspaceAgent(db, slug, connection, on, login));
  if (changed) {
    forgetReadiness();
    const name = (await db.selectFrom('connections').select('name').where('id', '=', connection).executeTakeFirst())?.name ?? connection;
    await record({ login, what: `${WHAT} · ${slug} · agentes`, from: on ? '' : name, to: on ? name : 'sin ese agente' });
  }
  return workspacesView();
}
