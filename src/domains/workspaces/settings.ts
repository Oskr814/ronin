import { claudeModel } from '@platform/integrations/claude/model-name.js';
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
  recordChange,
  readSettingsLog as readRegistroStore,
  SettingsError,
  readSettings,
  updateSettings,
  type SettingsLogEntry,
} from '@platform/config/settings-store.js';
import { taskDefaultEffort, taskDefaultModel } from '@platform/config/config.js';
import { sendMail } from '@platform/notify/notifier.js';
import { notificationsOf } from '../access/users.js';
import { profileOf } from '../access/profile.js';
import { readMember } from '../access/team-store.js';
import { anyModelChoices } from './agent-models.js';

// The dashboard's Ajustes (#174), stage 1:
//   GET  /api/settings           the person's profile, and for an admin the settings of General
//   POST /api/settings/values   { key, value }: a setting (admins); value null goes back to the default
//   GET  /api/settings/log  every change made here, newest first (admins)
//
// The values, the task types' choices and the record of changes are kept by
// platform/config/settings-store.ts, in Postgres. Mi perfil, the person's
// emails and «Mis cuentas» are access's (access/profile.ts, access/routes.ts).

export { SettingsError };

export type { SettingsLogEntry };

const LINEAR_TTL_MS = 10 * 60_000;

export const record = recordChange;

const currentSettings = () => readSettings();

// Who someone is in Linear, for Perfil (#713): one per workspace the
// person sees whose Linear team is chosen, with that team's people; and,
// for the repos of the others, one per repo that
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

export async function settingsPageView(login: string, admin: boolean, entries: RepoEntry[]): Promise<unknown> {
  const member = await readMember(login);
  return {
    me: { login, admin },
    perfil: await profileOf(login),
    notificaciones: notificationsOf(member, entries),
    // The address itself, only to an admin.
    ...(admin ? { notifyTo: config.notifyTo } : {}),
    linear: await linearTeams(entries),
    ...(admin
      ? {
          valores: settingsView(await currentSettings()),
          tareas: tasksView(await currentSettings()),
          fixed: { previewPortRange: config.previewPortRange, runnerId: config.runnerId, githubLogin: config.githubLogin },
          agente: { models: MODELS, efforts: EFFORTS, model: claudeModel(config.agentModel), effort: config.agentEffort },
          portal: { url: config.portal.url },
          dashboard: { url: config.dashboard.url },
        }
      : {}),
  };
}

const word = (value: SettingValue) => (value === true ? 'sí' : value === false ? 'no' : String(value));
const shown = (value: SettingValue, source: string) => `${word(value)}${source ? ` (${source})` : ''}`;
// The page of Ajustes a setting is on, for the Registro.
const SECTION: Record<string, string> = {
  dashboard: 'General',
  portal: 'General',
  tick: 'General',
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
    // A size of ronin's, in the Claude page's names (#1048).
    defaultModel: claudeModel(taskDefaultModel(task)) ?? null,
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
  await updateSettings(login, (file) => {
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
      from: shown(before.value, before.source === 'tablero' ? '' : 'por defecto'),
      to: shown(after.value, after.source === 'tablero' ? '' : 'por defecto'),
    });
    log.info(`ajustes: ${login} cambió ${def.key} a ${after.value} (${after.source})`);
  }
  return { setting: after };
}

// GET /api/settings/log: the last ones, newest first.
export function readSettingsLog(): Promise<SettingsLogEntry[]> {
  return readRegistroStore();
}

// POST /api/settings/tasks { task, model?, effort? }: a task type's own model
// or effort; null goes back to its level's (Ajustes → Workspaces) or its default.
export async function setTask(login: string, body: Record<string, unknown>): Promise<unknown> {
  const task = typeof body.task === 'string' ? body.task : '';
  if (!TASK_TYPES.includes(task)) throw new SettingsError('Ese tipo de tarea no existe.');
  const changes: Array<{ what: string; from: string; to: string }> = [];
  // A task type runs in every workspace: any account's models (#1019), ronin's names until one is read.
  const choices = await anyModelChoices();
  await updateSettings(login, (file) => {
    const tasks = { ...(file.tasks ?? {}) };
    const choice = { ...(tasks[task] ?? {}) };
    for (const [field, allowed] of [
      ['model', choices.models],
      ['effort', choices.efforts],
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
