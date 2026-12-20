import { log } from '../logger.js';

// The settings of the installation that can be changed from the dashboard
// (#174), only there (#840): what wins is the dashboard's value, then the
// default; .env doesn't set them. They live in the database (settings-store.ts),
// written only by the server (domains/workspaces/settings.ts); every process
// applies them over config when it loads it (config.ts), so the tick, a
// webhook handler or a worker started after a change already has it, and the
// server applies them again after each one it saves.
//
// Each one names the config field it sets (`path`, under config). Few on
// purpose: what nobody changed went back to the code (#840). Secrets, paths
// and ports never go here: they stay in .env, and the dashboard only shows
// whether they're set.

type Base = { key: string; path: string[] };
export type SettingDef =
  | (Base & { type: 'int'; default: number; min: number; max: number })
  | (Base & { type: 'bool'; default: boolean })
  | (Base & { type: 'text'; default: string; check: (value: string) => string | null });

export type SettingValue = number | boolean | string;

// ronin's own names, while an account's list hasn't been read (#1019):
// once it has, what's chosen is checked against it when it's saved
// (domains/workspaces/agent-models.ts), and here only that it's a name.
export const MODELS = ['opus', 'sonnet', 'haiku'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODEL_NAME = /^[A-Za-z0-9][\w.:[\]-]{0,99}$/;
// Every effort an agent takes: Claude's, and Codex's (none, minimal).
const ANY_EFFORT = ['none', 'minimal', ...EFFORTS];

const validTimezone = (value: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return null;
  } catch {
    return 'Esa zona horaria no existe (p. ej. America/Tegucigalpa).';
  }
};
const validWindow = (value: string) =>
  /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(value) ? null : 'Tiene que ser HH:MM-HH:MM (p. ej. 01:00-06:00).';

const int = (key: string, path: string[], def: number, min: number, max: number): SettingDef => ({ key, path, type: 'int', default: def, min, max });

export const SETTINGS: SettingDef[] = [
  // General
  int('dashboard.sessionDays', ['dashboard', 'sessionDays'], 7, 1, 90),
  int('portal.dailyLimit', ['portal', 'dailyLimit'], 5, 0, 100),
  int('portal.priorityDailyLimit', ['portal', 'priorityDailyLimit'], 1, 0, 100),
  int('portal.sessionDays', ['portal', 'sessionDays'], 30, 1, 365),
  int('portal.remindHours', ['portal', 'remindHours'], 12, 1, 168),
  int('portal.expireHours', ['portal', 'expireHours'], 24, 1, 720),
  int('tick.intervalMinutes', ['tickIntervalMinutes'], 30, 5, 240),
  int('tick.concurrency', ['tickConcurrency'], 3, 1, 10),
  // Each is a process of the agent that stays up between messages (#1079).
  int('chat.maxLive', ['chatMaxLive'], 6, 1, 20),
  // Exploración
  { key: 'explore.timezone', path: ['exploreTimezone'], type: 'text', default: 'America/Tegucigalpa', check: validTimezone },
  { key: 'explore.nightWindow', path: ['exploreNightWindow'], type: 'text', default: '01:00-06:00', check: validWindow },
  int('explore.functionsPerNight', ['exploreFunctionsPerNight'], 3, 0, 20),
  // Previews: past its time or the limits, one is paused, not taken down (#898)
  { key: 'preview.prepareData', path: ['previewPrepareData'], type: 'bool', default: true },
  { key: 'preview.prepareDataAlways', path: ['previewPrepareDataAlways'], type: 'bool', default: false },
  int('preview.ttlMinutes', ['previewTtlMinutes'], 60, 0, 1440),
  int('preview.maxPerWorkspace', ['previewMaxPerWorkspace'], 2, 1, 10),
  // Apps up at once, of every kind (domains/runtime/budget.ts)
  int('apps.maxUp', ['appsMaxUp'], 4, 1, 20),
];

export const settingDef = (key: string) => SETTINGS.find((s) => s.key === key);

// The task types a run can be (agent-task.ts's `type`), for their own model
// and effort, chosen here.
export const TASK_TYPES = [
  'plan',
  'implement-slice',
  'fix-issue',
  'fix-e2e',
  'fix-findings',
  'resolve-conflicts',
  'review-pr',
  'spike',
  'write-spec',
  'write-update',
  'explore-inventory',
  'explore-focus',
  'explore-function',
  'explore-evaluate',
  'explore-redo-after',
  'explore-feedback',
  'prepare-preview-data',
  'preview-seed-catalog',
  'preview-data-delta',
  'preview-app-manifest',
  'portal-request',
  'portal-interview',
  'portal-prototype',
  'portal-reproduce',
  'issue-prototype',
  'spec-prototype',
  'meeting-read',
  'pr-question',
  'improve',
  'live-edit',
  // The chat with ronin (#1079): what each person's session runs with until they choose another.
  'chat',
  'chat-summary',
];

export interface SettingsFile {
  values: Record<string, SettingValue>;
  // Per task type, its own model and effort.
  tasks?: Record<string, { model?: string; effort?: string }>;
}

// Why a value can't be saved, or null if it can.
export function invalidValue(def: SettingDef, value: unknown): string | null {
  switch (def.type) {
    case 'int':
      if (typeof value !== 'number' || !Number.isInteger(value)) return 'Tiene que ser un número entero.';
      return value < def.min || value > def.max ? `Tiene que estar entre ${def.min} y ${def.max}.` : null;
    case 'bool':
      return typeof value === 'boolean' ? null : 'Tiene que ser sí o no.';
    case 'text':
      return typeof value !== 'string' || !value.trim() ? 'No puede quedar vacío.' : def.check(value.trim());
  }
}

const saved = (def: SettingDef, file: SettingsFile) => {
  const value = file.values[def.key];
  return value !== undefined && invalidValue(def, value) === null ? value : undefined;
};

// What the setting is worth, and where that comes from.
function resolve(def: SettingDef, file: SettingsFile) {
  const mine = saved(def, file);

  return { value: mine ?? def.default, source: mine !== undefined ? ('tablero' as const) : ('defecto' as const), base: def.default };
}

// Puts each setting's value in place over `target` (config): the
// dashboard's, or else the default. Applying it again after a value was
// reset brings back the default.
export function applySettings(target: Record<string, unknown>, file: SettingsFile): void {
  for (const def of SETTINGS) {
    const holder = def.path.slice(0, -1).reduce<Record<string, unknown> | undefined>((at, part) => at?.[part] as Record<string, unknown> | undefined, target);
    if (!holder) continue;
    if (file.values[def.key] !== undefined && saved(def, file) === undefined)
      log.error(`ajustes: ${def.key}=${JSON.stringify(file.values[def.key])} no es válido, uso el de por defecto`);
    const { value } = resolve(def, file);
    holder[def.path[def.path.length - 1]] = def.type === 'text' ? (value as string).trim() : value;
  }
  // Per task type: read by agentModelFor / agentEffortFor (config.ts).
  const tasks: Record<string, { model?: string; effort?: string }> = {};
  for (const [task, choice] of Object.entries(file.tasks ?? {})) {
    if (!TASK_TYPES.includes(task) || !choice || typeof choice !== 'object') continue;
    const model = typeof choice.model === 'string' && MODEL_NAME.test(choice.model) ? choice.model : undefined;
    const effort = typeof choice.effort === 'string' && ANY_EFFORT.includes(choice.effort) ? choice.effort : undefined;
    if (model || effort) tasks[task] = { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  }
  target.taskOverrides = tasks;
}

export type SettingSource = 'tablero' | 'defecto';

export interface SettingView {
  key: string;
  type: SettingDef['type'];
  value: SettingValue;
  source: SettingSource;
  // What it'd be without the dashboard's value: the default.
  base: SettingValue;
  min?: number;
  max?: number;
}

export function settingsView(file: SettingsFile): SettingView[] {
  return SETTINGS.map((def) => ({
    key: def.key,
    type: def.type,
    ...resolve(def, file),
    ...(def.type === 'int' ? { min: def.min, max: def.max } : {}),
  }));
}
