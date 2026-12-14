import { sql } from 'kysely';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { workspacesReadiness, type Querier } from '@platform/integrations/registry/credentials.js';
import {
  addRepo,
  createWorkspace,
  deleteWorkspace,
  listWorkspaces,
  removeRepo,
  setDefaultAgent,
  setWorkspaceAgentSettings,
  renameWorkspace,
  changeWorkspaceSlug,
  setWorkspaceAgent,
  WorkspaceError,
} from '@domains/workspaces/workspaces.js';
import { cloneIfMissing } from '@platform/git/clone.js';
import { claudeAccountToken, normalizeClaudeToken, removeClaudeAccountToken, setClaudeAccountToken, validClaudeToken } from '@platform/claude/claude-tokens.js';
import { claudeConnectionOf } from '@platform/integrations/registry/credentials.js';
import { log } from '@platform/logger.js';
import { accountName } from '@platform/claude/claude-usage.js';
import { notifyChange } from '@platform/events/changes.js';
import { forgetWorkspaces } from '../access/workspace-scope.js';
import { record, SettingsError } from './settings.js';
import { readModelsOnConnect, workspaceModelChoices } from './agent-models.js';
import type { WorkspaceRef } from '@domains/access/types.js';

// Ajustes → Workspaces (#501, the plan of 15 Nov), admins only, also in
// personal mode: the workspaces of the installation, their repos and their
// agents, and what each still needs before ronin works in it. Each one's
// integrations are in Integraciones (`?workspace=<slug>`). Every change
// goes to the Registro, and to the model's events with who.

const WHAT = 'Workspaces';

const needDb = (): Querier => getDb();

// The model's words, as the dashboard's errors.
async function run<T>(change: () => Promise<T>): Promise<T> {
  try {
    return await change();
  } catch (error) {
    if (error instanceof WorkspaceError) throw new SettingsError(error.message, { status: error.status });
    throw error;
  }
}

// The workspaces, their names and repos, for Acceso and Usuarios.
export async function workspaceRefs(): Promise<WorkspaceRef[]> {
  return (await listWorkspaces(getDb())).map((w) => ({ slug: w.slug, name: w.name, repos: w.repos }));
}

export async function workspaceRef(slug: string): Promise<WorkspaceRef> {
  const w = (await workspaceRefs()).find((x) => x.slug === slug);
  if (!w) throw new SettingsError(`No hay un workspace ${slug}.`, { status: 404 });

  return w;
}

export async function workspacesView(): Promise<unknown> {
  const db = getDb();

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
    // Where a repo added here is cloned (#662): `<reposDir>/<owner>/<name>/repo`.
    reposDir: process.env.RONIN_REPOS_DIR ?? null,
  };
}

export async function addWorkspace(login: string, body: Record<string, unknown>): Promise<unknown> {
  const db = needDb();
  // The first one's default agent: the global Claude account (CLAUDE_CONFIG_DIR).
  await run(() => createWorkspace(db, { name: body.name, slug: body.slug }, login, { defaultAgent: accountName(config.claudeConfigDir ?? '') }));
  await record({ login, what: `${WHAT} · ${String(body.name).trim()}`, from: 'no existía', to: `creado (${String(body.slug)})` });
  return workspacesView();
}

// { name } or { slug } (#662: any workspace's slug can change). The view
// says the slug it has now (`slug`), for the page to go there.
export async function editWorkspace(login: string, slug: string, body: Record<string, unknown>): Promise<unknown> {
  const db = needDb();
  const before = (await listWorkspaces(db)).find((w) => w.slug === slug);
  let now = slug;
  if (body.name !== undefined) {
    await run(() => renameWorkspace(db, slug, body.name, login));
    await record({ login, what: `${WHAT} · ${slug} · nombre`, from: before?.name ?? '', to: String(body.name).trim() });
  }
  if (body.slug !== undefined) {
    now = await run(() => changeWorkspaceSlug(db, slug, body.slug, login));
    if (now !== slug) await record({ login, what: `${WHAT} · ${before?.name ?? slug} · slug`, from: slug, to: now });
    forgetWorkspaces();
  }
  notifyChange({ type: 'workspaces' });
  return { ...((await workspacesView()) as object), slug: now };
}

export async function removeWorkspace(login: string, slug: string): Promise<unknown> {
  const db = needDb();
  const before = (await listWorkspaces(db)).find((w) => w.slug === slug);
  await run(() => deleteWorkspace(db, slug, login));
  await record({ login, what: `${WHAT} · ${before?.name ?? slug}`, from: 'existía', to: 'borrado' });
  return workspacesView();
}

export async function workspaceAgent(login: string, slug: string, body: Record<string, unknown>): Promise<unknown> {
  const db = needDb();
  const connection = typeof body.connection === 'string' ? body.connection : '';
  if (!/^\d+$/.test(connection)) throw new SettingsError('falta qué agente');
  // The one that runs its tasks (#713).
  if (body.default === true) {
    if (await run(() => setDefaultAgent(db, slug, connection, login))) {
      notifyChange({ type: 'workspaces' });
      const name = (await db.selectFrom('connections').select('name').where('id', '=', connection).executeTakeFirst())?.name ?? connection;
      await record({ login, what: `${WHAT} · ${slug} · agente por defecto`, from: '', to: name });
    }
    return workspacesView();
  }
  const on = body.on !== false;
  const changed = await run(() => setWorkspaceAgent(db, slug, connection, on, login));
  if (changed) {
    notifyChange({ type: 'workspaces' });
    const name = (await db.selectFrom('connections').select('name').where('id', '=', connection).executeTakeFirst())?.name ?? connection;
    await record({ login, what: `${WHAT} · ${slug} · agentes`, from: on ? '' : name, to: on ? name : 'sin ese agente' });
  }
  return workspacesView();
}

// A repo added to the workspace from Ajustes (#662), and cloned in the
// background where its entry says: `path`, or under RONIN_REPOS_DIR (the
// repos volume in Docker). One taken out before comes back here, with its
// works and requests, also from another workspace (#713).
export async function addRepoTo(login: string, slug: string, body: Record<string, unknown>): Promise<unknown> {
  const db = needDb();
  const repo = typeof body.repo === 'string' ? body.repo.trim() : '';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new SettingsError('el repositorio va como owner/nombre');
  const given = typeof body.path === 'string' ? body.path.trim() : '';
  const dir = process.env.RONIN_REPOS_DIR;
  const path = given || (dir ? `${dir.replace(/\/+$/, '')}/${repo}/repo` : '');
  if (!path.startsWith('/')) throw new SettingsError('falta dónde clonarlo: una ruta absoluta');
  const added = await run(() => addRepo(db, repo, slug, path, login));
  notifyChange({ type: 'workspaces' });
  await record({ login, what: `${WHAT} · ${repo}`, from: added.back ? 'quitado' : 'no estaba', to: `en ${slug}` });
  void cloneIfMissing(repo, added.path).catch((error) => log.error(`repositorios: no se pudo clonar ${repo} en ${added.path}`, error));
  return { ...((await workspacesView()) as object), added: { repo, back: added.back, path: added.path } };
}

// A repo taken out of ronin (#662): it stays in the base, with its history,
// and its clone where it was. Never the last one.
export async function removeRepoFrom(login: string, body: Record<string, unknown>): Promise<unknown> {
  const db = needDb();
  const repo = typeof body.repo === 'string' ? body.repo.trim() : '';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new SettingsError('el repositorio va como owner/nombre');
  await run(() => removeRepo(db, repo, login));
  notifyChange({ type: 'workspaces' });
  await record({ login, what: `${WHAT} · ${repo}`, from: 'en ronin', to: 'quitado' });
  return workspacesView();
}

// The model and effort of a workspace's runs (#713): { model?, effort? },
// each one of the list or null for the general.
export async function workspaceAgentSettings(login: string, slug: string, body: Record<string, unknown>): Promise<unknown> {
  const db = needDb();
  // `agent`: whose levels (#1019), Claude's by default or Codex's, each in its
  // account's models once read; Claude's, ronin's names until then.
  if (body.agent !== undefined && body.agent !== 'claude' && body.agent !== 'codex') throw new SettingsError('Ese agente no existe.');
  const kind = body.agent === 'codex' ? 'codex' : 'claude';
  const choices = await workspaceModelChoices(slug, kind);
  const read = (from: Record<string, unknown>) => {
    const out: { model?: string | null; effort?: string | null } = {};
    for (const [key, list] of [
      ['model', choices.models],
      ['effort', choices.efforts],
    ] as const) {
      const value = from[key];
      if (value === undefined) continue;
      if (value !== null && (typeof value !== 'string' || !list.includes(value)))
        throw new SettingsError(key === 'model' ? 'Ese modelo no existe.' : 'Ese esfuerzo no existe.');
      out[key] = value as string | null;
    }
    return out;
  };
  // The deep level is model/effort; the fast and normal ones, under tiers (#739).
  const tiers: Partial<Record<'fast' | 'normal', { model?: string | null; effort?: string | null }>> = {};
  if (body.tiers !== undefined) {
    if (typeof body.tiers !== 'object' || body.tiers === null) throw new SettingsError('tiers: { fast?, normal? }');
    for (const [tier, choice] of Object.entries(body.tiers as Record<string, unknown>)) {
      if (tier !== 'fast' && tier !== 'normal') throw new SettingsError('Ese nivel no existe.');
      if (typeof choice !== 'object' || choice === null) throw new SettingsError(`tiers.${tier}: { model?, effort? }`);
      tiers[tier] = read(choice as Record<string, unknown>);
    }
  }
  const change = { ...read(body), ...(Object.keys(tiers).length ? { tiers } : {}) };
  const { before, after } = await run(() => setWorkspaceAgentSettings(db, slug, change, login, kind));
  const one = (a?: { model?: string; effort?: string }) => `${a?.model ?? 'modelo general'}, ${a?.effort ?? 'esfuerzo general'}`;
  const label = (a: typeof before) => `profundo: ${one(a)} · normal: ${one(a.tiers?.normal)} · rápido: ${one(a.tiers?.fast)}`;
  const what = `${WHAT} · ${slug} · ${kind === 'codex' ? 'modelo de Codex' : 'modelo'}`;
  if (label(before) !== label(after)) await record({ login, what, from: label(before), to: label(after) });
  return workspacesView();
}

// A workspace's Claude (#713): its account is its token. Pasted, it goes to
// the account that runs its tasks; without one, to a new account of the
// workspace's, which then runs them. One with its token refuses another:
// it's taken out first.
export async function connectWorkspaceClaude(login: string, slug: string, body: Record<string, unknown>): Promise<unknown> {
  const db = needDb();
  const token = normalizeClaudeToken(body.token);
  if (!validClaudeToken(token)) throw new SettingsError('Ese no es un token de Claude: pega el que empieza con sk-ant-oat, el que da claude setup-token.');
  const w = (await listWorkspaces(db)).find((x) => x.slug === slug);
  if (!w) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
  // Its Claude accounts only: a Codex one (#921) isn't this page's.
  const claude = w.agents.filter((a) => a.integration === 'claude');
  const current = claude.find((a) => a.default) ?? claude[0];
  if (current?.account && (await claudeAccountToken(current.account)))
    throw new SettingsError(`${w.name} ya tiene su cuenta de Claude (${current.account}) con su token: quítala antes de conectar otra`, { status: 409 });
  let account = current?.account ?? null;
  if (!account) {
    account = slug;
    const existing = await claudeConnectionOf(db, account);
    const id =
      existing?.id ??
      (
        await db
          .insertInto('connections')
          .values({
            integration: 'claude',
            name: `Claude · ${account}`,
            roles: ['agent'],
            actor_profile: 'service_account',
            credential_kind: 'subscription',
            config: JSON.stringify({ account, claudeConfigDir: `/claude/${account}` }),
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    await run(() => setWorkspaceAgent(db, slug, id, true, login));
    await run(() => setDefaultAgent(db, slug, id, login));
  }
  await setClaudeAccountToken(account, token, login).catch((error: unknown) => {
    throw new SettingsError((error as Error).message, { status: 409 });
  });
  notifyChange({ type: 'workspaces' });
  await readModelsOnConnect('claude', account);
  await record({ login, what: `${WHAT} · ${slug} · Claude`, from: 'sin token', to: `${account}, conectada` });
  return workspacesView();
}

// The workspace's Claude out: it stops running its tasks, and its token goes
// unless another workspace runs on the same account.
export async function removeWorkspaceClaude(login: string, slug: string): Promise<unknown> {
  const db = needDb();
  const all = await listWorkspaces(db);
  const w = all.find((x) => x.slug === slug);
  if (!w) throw new SettingsError(`no hay un workspace ${slug}`, { status: 404 });
  const claude = w.agents.filter((a) => a.integration === 'claude');
  const current = claude.find((a) => a.default) ?? claude[0];
  if (!current) throw new SettingsError(`${w.name} no tiene una cuenta de Claude`, { status: 404 });
  const shared = all.some((x) => x.slug !== slug && x.agents.some((a) => a.id === current.id));
  if (!shared && current.account) await removeClaudeAccountToken(current.account, login);
  await run(() => setWorkspaceAgent(db, slug, current.id, false, login));
  notifyChange({ type: 'workspaces' });
  await record({ login, what: `${WHAT} · ${slug} · Claude`, from: current.account ?? current.name, to: 'sin cuenta' });
  return workspacesView();
}
