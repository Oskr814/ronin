import { tierOf } from '@platform/config/tiers.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { linearKey, teamPeople, teamPeopleById } from '@platform/linear/linear-api.js';
import { linearKeyEnv } from '@platform/linear/key-env.js';
import { getDb } from '@platform/db/db.js';
import {
  applySettings,
  EFFORTS,
  invalidValue,
  MODELS,
  settingDef,
  settingsView,
  TASK_TYPES,
  type SettingsFile,
  type SettingValue,
} from '@platform/config/settings.js';
import {
  appendSettingsLog,
  readSettingsLog as readRegistroStore,
  readSettings,
  updateSettings,
  type SettingsLogEntry,
} from '@platform/config/settings-store.js';
import { taskDefaultEffort, taskDefaultModel, taskEnvEffort, taskEnvModel } from '@platform/config/config.js';
import { sendMail } from '@platform/notify/notifier.js';
import { readTeam, withTeam } from '../access/team.js';
import type { Member } from '@domains/access/types.js';
import { renameAccount } from '../access/dashboard-accounts.js';
import { EVENTS, eventsOf, isEvent } from '@platform/notify/notifications.js';
import { DomainError } from '@platform/errors.js';

// The dashboard's Ajustes (#174), stage 1:
//   GET  /api/settings           the person's profile, and for an admin the settings of General
//   POST /api/settings/profile    { name?, email?, linear?: { key, id } }: their own profile (in people.json, access/team.ts); `key`, a workspace's slug or, where it has no Linear team, a repo
//   POST /api/settings/values   { key, value }: a setting (admins); value null goes back to .env's
//   GET  /api/settings/log  every change made here, newest first (admins)
//   POST /api/settings/notifications  { repo, event, on }: one of their own emails (stage 4)
//
// The values, the task types' choices and the record of changes are kept by
// platform/config/settings-store.ts: Postgres with DATABASE_URL, else SETTINGS_DATA_DIR's
// settings.json and registro.jsonl. The team is people.json there (access/team.ts).

export class SettingsError extends DomainError {}

// What a person says about themselves (Perfil): part of their entry in the
// team (access/team.ts).
export type Profile = Pick<Member, 'name' | 'email' | 'linear'>;
const profile = (m: Member | undefined): Profile => ({
  ...(m?.name ? { name: m.name } : {}),
  ...(m?.email ? { email: m.email } : {}),
  ...(m?.linear ? { linear: m.linear } : {}),
});

export type { SettingsLogEntry };

const NAME_MAX = 120;
const EMAIL_MAX = 254;
const LINEAR_TTL_MS = 10 * 60_000;

const isEmail = (email: string) => email.length <= EMAIL_MAX && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export async function record(entry: Omit<SettingsLogEntry, 'at'>, now = new Date()): Promise<void> {
  await appendSettingsLog(config.settings.dataDir, { at: now.toISOString(), ...entry });
}

const currentSettings = () => readSettings(config.settings.dataDir);

export async function profileOf(login: string): Promise<Profile> {
  return profile((await readTeam()).people[login]);
}

// Who someone is in Linear, for Perfil (#713): one per workspace the
// person sees whose Linear team is chosen, with that team's people; and,
// for the repos of the others (or without a database), one per repo that
// has Linear, as before. Each read once every few minutes; a Linear that
// doesn't answer leaves it out.
export interface LinearTeam {
  // What the person's choice is kept under: the workspace's slug, or the repo.
  key: string;
  name: string;
  repos: string[];
  team: string;
  workspace?: string;
  people: Array<{ id: string; name: string }>;
}

const linearCache = new Map<string, { at: number; value: { team: string; workspace?: string; people: Array<{ id: string; name: string }> } | null }>();
async function cachedPeople(
  id: string,
  read: () => Promise<{ team: string; workspace?: string; people: Array<{ id: string; name: string }> } | null>,
  what: string,
  now: number,
) {
  const cached = linearCache.get(id);
  if (cached && now - cached.at < LINEAR_TTL_MS) return cached.value;
  const value = await read().catch((error) => {
    log.error(`ajustes: no se pudo leer el equipo de Linear de ${what}`, error);
    return cached?.value ?? null;
  });
  linearCache.set(id, { at: now, value });
  return value;
}

// The workspaces with their Linear team chosen: their repos, and the key of their connection.
async function workspaceTeams(): Promise<Array<{ slug: string; name: string; repos: string[]; teamId: string; key: string | null }>> {
  const db = getDb();
  if (!db) return [];
  const rows = await db.selectFrom('workspaces').select(['id', 'slug', 'name', 'issues_scope']).execute();
  const projects = await db.selectFrom('projects').select(['workspace_id', 'repo']).where('archived_at', 'is', null).execute();
  const out = [];
  for (const w of rows) {
    const linear = (w.issues_scope as { linear?: { connectionId?: string; teamId?: string } } | null)?.linear;
    if (!linear?.connectionId || !linear.teamId) continue;
    const connection = await db.selectFrom('connections').select(['id', 'config']).where('id', '=', linear.connectionId).executeTakeFirst();
    if (!connection) continue;
    out.push({
      slug: w.slug,
      name: w.name,
      repos: projects.filter((p) => p.workspace_id === w.id).map((p) => p.repo),
      teamId: linear.teamId,
      key: process.env[linearKeyEnv(connection.id, connection.config)] || null,
    });
  }
  return out;
}

export async function linearTeams(entries: RepoEntry[], now = Date.now()): Promise<LinearTeam[]> {
  const seen = new Set(entries.map((e) => e.productRepo));
  const workspaces = (await workspaceTeams()).filter((w) => w.repos.some((r) => seen.has(r)));
  const covered = new Set(workspaces.flatMap((w) => w.repos));
  const byWorkspace = await Promise.all(
    workspaces.map(async (w) => {
      if (!w.key) return null;
      const value = await cachedPeople(`workspace:${w.slug}:${w.teamId}`, () => teamPeopleById(w.key!, w.teamId), w.name, now);
      return value ? { key: w.slug, name: w.name, repos: w.repos, ...value } : null;
    }),
  );
  const byRepo = await Promise.all(
    entries
      .filter((entry) => !covered.has(entry.productRepo))
      .map(async (entry) => {
        const key = linearKey(entry);
        if (!key) return null;
        const value = await cachedPeople(`repo:${entry.productRepo}`, () => teamPeople(entry, key), entry.productRepo, now);
        return value ? { key: entry.productRepo, name: entry.productRepo, repos: [entry.productRepo], ...value } : null;
      }),
  );
  return [...byWorkspace, ...byRepo].filter((t) => t !== null);
}

// Each repo the person sees, with the emails they get from it: what they
// chose, or the defaults (platform/notify/notifications.ts).
export function notificationsOf(member: Member | undefined, entries: RepoEntry[]) {
  return entries.map((entry) => ({
    repo: entry.productRepo,
    events: eventsOf(member ?? {}, entry.productRepo, entry),
    chosen: Boolean(member?.notify?.[entry.productRepo]),
    deploy: Boolean(entry.deploy),
  }));
}

export async function settingsPageView(login: string, admin: boolean, entries: RepoEntry[]): Promise<unknown> {
  const member = (await readTeam()).people[login];
  return {
    me: { login, admin },
    perfil: profile(member),
    notificaciones: notificationsOf(member, entries),
    // The address itself, only to an admin.
    ...(admin ? { notifyTo: config.notifyTo } : {}),
    linear: await linearTeams(entries),
    ...(admin
      ? {
          valores: settingsView(await currentSettings()),
          tareas: tasksView(await currentSettings()),
          fixed: { previewPortRange: config.previewPortRange, runnerId: config.runnerId, githubLogin: config.githubLogin },
          portal: { url: config.portal.url },
          dashboard: { url: config.dashboard.url },
        }
      : {}),
  };
}

const word = (value: SettingValue) => (value === true ? 'sí' : value === false ? 'no' : value === '' ? '(el de Claude)' : String(value));
const shown = (value: SettingValue, source: string) => `${word(value)}${source ? ` (${source})` : ''}`;
// The page of Ajustes a setting is on, for the Registro.
const SECTION: Record<string, string> = {
  dashboard: 'General',
  portal: 'General',
  agent: 'Agentes',
  tick: 'Agentes',
  retry: 'Agentes',
  explore: 'Exploración',
  preview: 'Previews',
};
const sectionOf = (key: string) => SECTION[key.split('.')[0]] ?? 'General';

// Per task type: what's chosen here, and what it'd be without it.
function tasksView(file: SettingsFile) {
  return TASK_TYPES.map((task) => ({
    task,
    // Its level (#739): what it runs with when nothing more specific says.
    tier: tierOf(task),
    model: file.tasks?.[task]?.model ?? '',
    effort: file.tasks?.[task]?.effort ?? '',
    envModel: taskEnvModel(task) ?? null,
    envEffort: taskEnvEffort(task) ?? null,
    defaultModel: taskDefaultModel(task) ?? null,
    defaultEffort: taskDefaultEffort(task) ?? null,
  }));
}

// POST /api/settings/values: saves one, applies it to this process's config
// right away, and records it.
export async function setValue(login: string, body: Record<string, unknown>): Promise<unknown> {
  const def = typeof body.key === 'string' ? settingDef(body.key) : undefined;
  if (!def) throw new SettingsError('Ese ajuste no existe.');
  const value = body.value;
  if (value !== null) {
    const problem = invalidValue(def, value);
    if (problem) throw new SettingsError(problem);
  }
  const clean = typeof value === 'string' && def.type === 'text' ? value.trim() : value;
  const before = settingsView(await currentSettings()).find((s) => s.key === def.key)!;
  await updateSettings(config.settings.dataDir, login, (file) => {
    file.values ??= {};
    if (value === null) delete file.values[def.key];
    else file.values[def.key] = clean as SettingValue;
  });
  applySettings(config as unknown as Record<string, unknown>, await currentSettings());
  const after = settingsView(await currentSettings()).find((s) => s.key === def.key)!;
  if (before.value !== after.value || before.source !== after.source) {
    await record({
      login,
      what: `${sectionOf(def.key)} · ${def.key}`,
      from: shown(before.value, before.source === 'tablero' ? '' : before.source === 'env' ? '.env' : 'por defecto'),
      to: shown(after.value, after.source === 'tablero' ? '' : after.source === 'env' ? '.env' : 'por defecto'),
    });
    log.info(`ajustes: ${login} cambió ${def.key} a ${after.value} (${after.source})`);
  }
  return { setting: after };
}

// POST /api/settings/profile: only the person's own. An empty string clears a field.
export async function saveProfile(
  login: string,
  body: Record<string, unknown>,
  teams: Array<Pick<LinearTeam, 'key' | 'name' | 'repos' | 'people'>>,
): Promise<unknown> {
  const changes: Array<Omit<SettingsLogEntry, 'at' | 'login'>> = [];
  const saved = await withTeam((file) => {
    const p: Member = { ...(file.people[login] ?? {}) };
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || body.name.trim().length > NAME_MAX) throw new SettingsError(`El nombre puede tener hasta ${NAME_MAX} caracteres.`);
      const name = body.name.trim();
      if ((p.name ?? '') !== name) changes.push({ what: 'Perfil · nombre', from: p.name ?? '—', to: name || '—' });
      if (name) p.name = name;
      else delete p.name;
    }
    // One email per person (#663): the one they enter with, which only an
    // admin changes, in Usuarios.
    if (body.email !== undefined) throw new SettingsError('Tu correo lo cambia un administrador, en Ajustes → Usuarios.', { status: 403 });
    if (body.linear !== undefined) {
      // `repo` is what the page sent before #713.
      const { key, repo, id } = (body.linear ?? {}) as { key?: unknown; repo?: unknown; id?: unknown };
      const team = teams.find((t) => t.key === (key ?? repo));
      if (!team) throw new SettingsError('Ese workspace no tiene Linear, o no lo ves.');
      const person = id === null || id === '' ? null : team.people.find((x) => x.id === id);
      if (person === undefined) throw new SettingsError('Esa persona no está en el equipo de Linear.');
      const linear = { ...(p.linear ?? {}) };
      const was = (linear[team.key] ?? team.repos.map((r) => linear[r]).find(Boolean))?.name ?? '—';
      // A workspace's replaces what was chosen repo by repo in it.
      for (const r of team.repos) if (r !== team.key) delete linear[r];
      if (person) linear[team.key] = { id: person.id, name: person.name };
      else delete linear[team.key];
      if (was !== (person?.name ?? '—')) changes.push({ what: `Perfil · Linear de ${team.name}`, from: was, to: person?.name ?? '—' });
      if (Object.keys(linear).length) p.linear = linear;
      else delete p.linear;
    }
    file.people[login] = p;
    return profile(p);
  });
  // One name per person (#663): their account's too.
  if (typeof body.name === 'string' && body.name.trim())
    await renameAccount(login, body.name).catch((error) => log.error(`equipo: no se pudo poner el nombre de la cuenta de ${login}`, error));
  for (const change of changes) await record({ login, ...change });
  return { perfil: saved };
}

// GET /api/settings/log: the last ones, newest first.
export function readSettingsLog(): Promise<SettingsLogEntry[]> {
  return readRegistroStore(config.settings.dataDir);
}

const EVENT_NAME: Record<string, string> = {
  'pedido-equipo': 'pedido para el equipo',
  'pedido-revisar': 'pedido para revisar',
  'pedido-prioritario': 'pedido prioritario',
  reunion: 'propuestas de una reunión',
  bloqueo: 'bloqueos',
};

// POST /api/settings/notifications: only the person's own, only a repo they
// see. The first change in a repo saves their defaults with it.
export async function saveNotifications(login: string, body: Record<string, unknown>, entries: RepoEntry[]): Promise<unknown> {
  const entry = entries.find((e) => e.productRepo === body.repo);
  if (!entry) throw new SettingsError('Ese repositorio no está entre los que ves.');
  if (!isEvent(body.event)) throw new SettingsError('Ese aviso no existe.');
  if (typeof body.on !== 'boolean') throw new SettingsError('Falta si lo quieres o no.');
  const event = body.event;
  const on = body.on;
  const changed = await withTeam((team) => {
    const m: Member = { ...(team.people[login] ?? {}) };
    const before = eventsOf(m, entry.productRepo, entry);
    const after = EVENTS.filter((e) => (e === event ? on : before.includes(e)));
    m.notify = { ...(m.notify ?? {}), [entry.productRepo]: after };
    team.people[login] = m;
    return before.includes(event) !== on;
  });
  if (changed) await record({ login, what: `Notificaciones · ${entry.productRepo} · ${EVENT_NAME[event]}`, from: on ? 'no' : 'sí', to: on ? 'sí' : 'no' });
  return { notificaciones: notificationsOf((await readTeam()).people[login], entries) };
}

// POST /api/settings/tasks { task, model?, effort? }: a task type's own model
// or effort; null goes back to .env's (AGENT_MODEL_<TIPO>) or the general one.
export async function setTask(login: string, body: Record<string, unknown>): Promise<unknown> {
  const task = typeof body.task === 'string' ? body.task : '';
  if (!TASK_TYPES.includes(task)) throw new SettingsError('Ese tipo de tarea no existe.');
  const changes: Array<{ what: string; from: string; to: string }> = [];
  await updateSettings(config.settings.dataDir, login, (file) => {
    const tasks = { ...(file.tasks ?? {}) };
    const choice = { ...(tasks[task] ?? {}) };
    for (const [field, allowed] of [
      ['model', MODELS],
      ['effort', EFFORTS],
    ] as const) {
      if (body[field] === undefined) continue;
      const value = body[field] === null ? '' : String(body[field]);
      if (value && !allowed.includes(value)) throw new SettingsError(field === 'model' ? 'Ese modelo no existe.' : 'Ese esfuerzo no existe.');
      const before = choice[field] ?? '';
      if (value) choice[field] = value;
      else delete choice[field];
      if (before !== value)
        changes.push({ what: `Agentes · ${task} · ${field === 'model' ? 'modelo' : 'esfuerzo'}`, from: before || 'sin elegir', to: value || 'sin elegir' });
    }
    if (Object.keys(choice).length) tasks[task] = choice;
    else delete tasks[task];
    file.values ??= {};
    file.tasks = tasks;
  });
  applySettings(config as unknown as Record<string, unknown>, await currentSettings());
  for (const change of changes) await record({ login, ...change });
  return { tareas: tasksView(await currentSettings()) };
}

// GET /api/settings/connections, Ajustes → Instalación: what ronin itself
// needs from .env, which isn't an integration (#501): the webhooks' secret, the signatures and the integrations' key. Never the
// values: only whether they're set. GitHub, the mail and the agents are in
// Integraciones (integrations.ts).
export async function connectionsView(): Promise<unknown> {
  const set = (value: string) => Boolean(value);
  return {
    webhookSecret: set(config.webhookSecret),
    connectionsKey: set(config.connectionsKey),
    sessions: { dashboard: set(config.dashboard.sessionSecret), portal: set(config.portal.sessionSecret) },
    urls: { dashboard: config.dashboard.url, portal: config.portal.url },
    // The installation's mail (#501): one sender for every workspace.
    mail: { user: config.gmailUser, password: set(config.gmailAppPassword) },
  };
}

// POST /api/settings/connections/mail: a test email to the person's own
// address (Perfil), from GMAIL_USER.
export async function testMail(login: string): Promise<unknown> {
  const email = (await profileOf(login)).email;
  if (!email) throw new SettingsError('Pon tu correo en Perfil para mandarte la prueba.');
  try {
    await sendMail(
      {
        to: email,
        subject: '[ronin] Correo de prueba',
        text: `Si lees esto, ronin puede mandar correos desde ${config.gmailUser}.\n\nLo pediste desde Ajustes → Instalación.`,
      },
      'ronin',
    );
  } catch (error) {
    throw new SettingsError(`No salió: ${(error as Error).message.split('\n')[0]}`, { status: 502 });
  }
  return { to: email };
}
