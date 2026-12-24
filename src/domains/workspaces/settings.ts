import { claudeModel } from '@platform/integrations/claude/model-name.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { applySettings, EFFORTS, invalidValue, MODELS, settingDef, settingsView, type SettingValue } from '@platform/config/settings.js';
import {
  recordChange,
  readSettingsLog as readRegistroStore,
  SettingsError,
  readSettings,
  updateSettings,
  type SettingsLogEntry,
} from '@platform/config/settings-store.js';
import { sendMail } from '@platform/notify/notifier.js';
import { notificationsOf } from '../access/users.js';
import { profileOf } from '../access/profile.js';
import { readMember } from '../access/team-store.js';
import { jiraProjects, linearTeams } from './tracker-people.js';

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

export const record = recordChange;

const currentSettings = () => readSettings();

export async function settingsPageView(login: string, admin: boolean, entries: RepoEntry[]): Promise<unknown> {
  const [member, linear, jira] = await Promise.all([readMember(login), linearTeams(entries), jiraProjects(entries)]);

  return {
    me: { login, admin },
    perfil: await profileOf(login),
    notificaciones: notificationsOf(member, entries),
    // The address itself, only to an admin.
    ...(admin ? { notifyTo: config.notifyTo } : {}),
    linear,
    jira,
    ...(admin
      ? {
          valores: settingsView(await currentSettings()),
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
