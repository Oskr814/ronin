import type { TrackerStates } from './states-model.js';
import { capital, type Words } from '@apps/dashboard/src/lib/words.js';
import type { Level, LevelMap } from '@apps/dashboard/src/lib/levels.js';
import { short } from '@ui/time.js';

// Ajustes' words, and the shapes of what /api/settings answers (its
// services say `unknown`, so the page says what it reads). The JSON keys
// are the server's, in Spanish.

export type Value = string | number | boolean;

export interface Setting {
  key: string;
  type: 'int' | 'bool' | 'text';
  value: Value;
  source: 'tablero' | 'defecto';
  base: Value;
  min?: number;
  max?: number;
}

export interface Notifications {
  repo: string;
  events: string[];
  chosen: boolean;
}

export interface Page {
  me: { login: string; admin: boolean };
  perfil: { name?: string; email?: string; linear?: Record<string, { id: string; name?: string }> };
  notificaciones: Notifications[];
  notifyTo?: string;
  // Who they are in Linear (#713): one per workspace with its Linear team
  // (`key` its slug), or per repo where the workspace has none.
  linear: Array<{ key: string; name: string; repos: string[]; team: string; workspace?: string | null; people: Array<{ id: string; name: string }> }>;
  valores: Setting[];
  fixed: { previewPortRange: string; runnerId: string; githubLogin: string };
  // The models and efforts a run can take, and the ones a workspace that
  // doesn't choose runs its deep level with (#840: in the code).
  agente: { models: string[]; efforts: string[]; model: string; effort: string };
  portal: { url: string };
  dashboard: { url: string };
}

export interface LogEntry {
  at: string;
  login: string;
  what: string;
  from: string;
  to: string;
}

// Instalación (#501): what isn't an integration, only whether it's set.
export interface Connections {
  webhookSecret: boolean;
  connectionsKey: boolean;
  sessions: { dashboard: boolean; portal: boolean };
  // The installation's mail (#501): one sender for every workspace.
  mail?: { user: string; password: boolean };
}

// Integraciones (#501): each role, and what the workspace still needs.
export interface GithubCheck {
  ok: boolean;
  login?: string;
  expires?: string;
  error?: string;
  rate?: { remaining: number; limit: number; resetAt: string };
}
export interface Integrations {
  db: boolean;
  // Whose they are, and every workspace, to choose from (#501, workspaces).
  workspace?: { slug: string; name: string } | null;
  workspaces?: Array<{ slug: string; name: string }>;
  ready: boolean;
  missing: string[];
  key?: boolean;
  personal?: boolean;
  code: {
    name: string;
    integration: string;
    credential: boolean;
    github: GithubCheck | null;
    repos: string[];
    // ronin's GitHub App, when it works as one; one made here, waiting to be installed (#610).
    app?: { slug: string; appId: string; installationId: string; url: string } | null;
    pendingApp?: { slug: string; install: string } | null;
    // ronin's identity on GitHub (#617).
    identity?: { kind: 'app' | 'service' | 'person'; login: string | null; person?: string } | null;
    people?: 'one' | 'many';
    // It still goes with the default workspace's GitHub (#688).
    shared?: boolean;
  } | null;
  // ronin's public address (the portal's): where a GitHub App's webhooks go.
  publicUrl?: string;
  issues: { name: string; integration: string; sameAsCode: boolean; repos: string[] } | null;
  // Linear (#501): its connections, whether each answers, and the workspace's team.
  linear?: LinearIntegration;
  // JIRA (#501): its connection, whether it answers, and the workspace's project.
  jira?: JiraIntegration;
  options: { github: boolean };
  mail: { user: string; password: boolean };
}

// Ajustes → Workspaces (#501): each with its repos, its agents and what it
// still needs (`ready` null: it has no repos, nothing to work on).
export interface WorkspaceRow {
  slug: string;
  // The slugs it had before (#662): a link with one goes to it.
  aliases?: string[];
  name: string;
  repos: string[];
  // `kind` 'gateway' (#1302): Claude through a gateway, at `baseUrl`.
  agents: Array<{ id: string; name: string; integration: string; account: string | null; default: boolean; kind?: string | null; baseUrl?: string | null }>;
  issues: string | null;
  code: string | null;
  ready: boolean | null;
  missing: string[];
}
export interface Workspaces {
  db: boolean;
  workspaces: WorkspaceRow[];
  // The installation's agents, to add to a workspace.
  agents?: Array<{ id: string; name: string; account: string | null }>;
  // After moving a repo: how many of its works are still going.
  // Where a repo added from here is cloned (#662), when the server says.
  reposDir?: string | null;
  // After adding one: whether it was there before, and where it's cloned.
  added?: { repo: string; back: boolean; path: string };
  // After connecting a gateway (#1302): its connection.
  connected?: string;
}

export interface LinearCheck {
  ok: boolean;
  error?: string;
  user?: string;
  org?: { name: string; urlKey: string };
  teams?: Array<{ id: string; key: string; name: string }>;
}
export interface LinearIntegration {
  connections: Array<{ id: string; name: string; credential: boolean; check: LinearCheck | null; apiKeyEnv: string | null }>;
  scope: { connectionId: string; teamId: string; teamKey: string; teamName: string } | null;
  // The connection the workspace's repos already use in their configuration.
  suggested: string | null;
  // The team's states and the mapping of ronin's to them (#1022); null when Linear didn't answer.
  states?: TrackerStates | null;
}

export interface JiraCheck {
  ok: boolean;
  error?: string;
  account?: { id: string; name: string };
  projects?: Array<{ key: string; name: string }>;
}
export interface JiraIntegration {
  connections: Array<{ id: string; name: string; site: string | null; credential: boolean; check: JiraCheck | null }>;
  scope: { connectionId: string; projectKey: string; projectName: string } | null;
  // The project's issue types (#1022); null when JIRA didn't answer.
  types?: Array<{ id: string; name: string; default: boolean }> | null;
  // The project's statuses and the mapping of ronin's states to them (#1022); null when JIRA didn't answer.
  states?: TrackerStates | null;
}

export interface Plan {
  id: string;
  name: string;
  priceUsd: number | null;
}
export interface UsageWindow {
  utilization: number;
  resetsAt: string;
}
// The last time its quota was asked again from here (#906).
export interface QuotaProbe {
  at: string;
  outcome: 'available' | 'exhausted' | 'failed';
  error?: string;
}
export interface Account {
  account: string;
  claudeConfigDir: string;
  repos: string[];
  // What its login says (#1050): Desconocido when it can't be read.
  plan: Plan;
  usage: { measuredAt: string; fiveHour?: UsageWindow; sevenDay?: UsageWindow; probe?: QuotaProbe } | null;
  // Its state in the quota registry (#508).
  quota: { state: 'available' | 'exhausted' | 'unknown'; resetAt?: string; resetEstimated?: boolean; window?: 'five_hour' | 'seven_day' } | null;
  // Whether it has the token of `claude setup-token`; its value never comes here.
  tokenSet: boolean;
}
export interface Accounts {
  cuentas: Account[];
}

// A model an agent account has (#1019), as the server keeps it
// (platform/integrations/contract/agent.ts's AgentModel).
export interface AgentModel {
  value: string;
  name: string;
  default?: boolean;
  older?: boolean;
  efforts: string[];
  defaultEffort?: string;
  // Who serves it, when a gateway says (#1302).
  provider?: string;
}
// How a gateway is now (#1302): GET /settings/workspaces/<slug>/gateways/<id>.
export interface GatewayState {
  id: string;
  baseUrl: string;
  models: number;
  budget: { spent: number; max: number } | null;
  state: 'ok' | 'out' | 'down';
  resetAt: string | null;
  error: string | null;
}
// An account's models, and when they were read; `triedAt`/`error`, the last time they were asked.
export interface AgentModels {
  integration: string;
  account: string;
  models: AgentModel[];
  // The ones used of a gateway's (#1353), null for all; and the ones that came after picking them.
  chosen?: string[] | null;
  fresh?: string[];
  measuredAt: string | null;
  triedAt: string;
  error: string | null;
  // Codex's small model (#1048): what its fast and normal levels run with when none is chosen.
  small?: string | null;
}
export type { CodexAccount, CodexAccounts, CodexLogin, CodexWindow } from './codex-model.js';

// Their account of ronin (#617), what they enter the dashboard with.
export interface RoninAccount {
  email: string;
  hasPassword: boolean;
  disabled: boolean;
  link?: { kind: 'invite' | 'reset'; expiresAt: string };
}
export interface Person {
  login: string;
  account: RoninAccount | null;
  name?: string;
  email?: string;
  role: 'admin' | 'member';
  envAdmin: boolean;
  lastSeenAt?: string;
  addedBy?: string;
}
// A member's role in a workspace (#713): the chosen one (null: the
// workspace's default), and how many of its repos have their own.
export interface WorkspaceRole {
  slug: string;
  name: string;
  role: Role | null;
  default: Role;
  exceptions: number;
}
export interface Team {
  people: Array<Person & { workspaces: WorkspaceRole[] }>;
}
export interface User extends Person {
  notificaciones: Notifications[];
  workspaces: WorkspaceRole[];
}

// A workspace's Acceso (#713): each person's role there and in each repo.
export interface AccessRepo {
  repo: string;
  role: Role;
  desplegar: boolean;
  own: { role?: Role; desplegar?: boolean };
}
export interface AccessPerson {
  login: string;
  name?: string;
  email?: string;
  admin: boolean;
  envAdmin: boolean;
  role: Role | null;
  desplegar: boolean;
  lastSeenAt?: string;
  repos: AccessRepo[];
}
export interface Access {
  workspace: { slug: string; name: string };
  repos: string[];
  deploys: boolean;
  default: Role;
  people: AccessPerson[];
}

export interface RepoApp {
  id: string;
  inManifest: boolean;
  portal: boolean;
  name?: string;
  description?: string;
  explore: boolean;
  nightly: boolean;
  knowledgePortal: boolean;
  knowledgePreviews: boolean;
  project?: string;
}
export interface Repo {
  repo: string;
  productRepoPath: string;
  claudeConfigDir?: string;
  baseRef?: string;
  portal: { name: string; notifyTo: string[] } | null;
  apps: RepoApp[];
  linear: { projects: string[] } | null;
  deploy: { prerelease: boolean; selective: boolean; auto: string | null } | null;
  autoMerge: boolean;
  mergeAsAdmin: boolean;
  knowledgeCode: boolean;
  concurrency: number | null;
  // Where its apps come from (#925): the one ronin keeps for it, which
  // wins, with its earlier versions, and the repo's own ronin.app.json.
  manifest: { own: string | null; stored: (ManifestVersion & { history?: ManifestVersion[] }) | null };
}
// A version of the manifest: who made it (`ronin`, or a person), why and when.
export type ManifestVersion = { text: string; by: string; at: string; why?: string };
export interface Repos {
  models: string[];
  efforts: string[];
  defaults: { baseRef: string; model: string; effort: string; concurrency: number };
  maxConcurrency: number;
  repos: Repo[];
}

// The portal's accounts (#114): role Usuario in Usuarios.
export interface Grant {
  repo: string;
  app: string;
}
export interface PortalApp extends Grant {
  org: string;
  name: string;
  description?: string;
}
export interface PortalUser {
  id: string;
  name: string;
  email: string;
  // The dashboard login it enters as, if it's someone of the team's (#617).
  login?: string;
  grants: Grant[];
  dailyLimit?: number | null;
  disabled: boolean;
  hasPassword: boolean;
  link?: { expiresAt: string };
  createdBy: string;
  lastLoginAt?: string;
  today?: { used: number; limit: number };
}
export interface Portal {
  dailyLimit: number;
  apps: PortalApp[];
  users: PortalUser[];
}
// What an account's change answers: a link that didn't go out by email, to pass on.
export interface PortalChange {
  user: PortalUser;
  sent?: boolean;
  url?: string;
}

// What each setting is, in words; the server says its value and where it comes from.
// The words of the repos' integration say what a change is (#611).
export const settings = (words: Words): Record<string, [string, string, string]> => ({
  'dashboard.sessionDays': [
    'Duración de la sesión',
    'Cuánto dura una sesión del tablero antes de volver a entrar. Las que ya están abiertas no cambian.',
    'días',
  ],
  'portal.dailyLimit': ['Pedidos por día', 'Los que puede empezar cada persona del portal por día, salvo que su cuenta tenga otro tope.', 'pedidos'],
  'portal.priorityDailyLimit': [
    'Prioritarios por día',
    'Los pedidos que cada persona del portal puede marcar como prioritarios al aprobarlos, por día. 0 apaga la opción.',
    'pedidos',
  ],
  'portal.sessionDays': ['Duración de la sesión del portal', 'Las sesiones que ya están abiertas no cambian.', 'días'],
  'portal.remindHours': [
    'Recordatorio de un pedido en espera',
    'Si la persona no responde, le llega un correo a estas horas del último mensaje de ronin. Igual o mayor que el vencimiento: no hay recordatorio.',
    'horas',
  ],
  'portal.expireHours': ['Vencimiento de un pedido en espera', 'Sin respuesta, el pedido se cancela solo a estas horas del último mensaje de ronin.', 'horas'],
  'tick.intervalMinutes': [
    'Cada cuánto corre el tick',
    'La conciliación de todos los repositorios, contada desde la hora en punto (30: a las :00 y a las :30). Solo con la base de datos: sin ella, la frecuencia la decide el cron.',
    'min',
  ],
  'tick.concurrency': [
    'Tareas por repositorio',
    'Las que corren juntas en cada repositorio, de todos los flujos (issues, reviews, /spike, novedades, exploración). Cada repositorio tiene su propia cola, y puede tener su número en Repositorios.',
    'a la vez',
  ],
  'chat.maxLive': [
    'Conversaciones abiertas a la vez',
    'En toda la instalación, una por persona y conversación: cada una ocupa memoria del servidor. Con el cupo lleno se pausa la que lleva más tiempo quieta, y sigue donde quedó con su próximo mensaje.',
    'en total',
  ],
  'explore.timezone': ['Zona horaria', `La ventana nocturna, la fecha de cada corrida y la semana de su ${words.change.one}.`, ''],
  'explore.nightWindow': ['Ventana nocturna', 'HH:MM-HH:MM; puede cruzar la medianoche. Pasado el fin no empieza ninguna función nueva.', ''],
  'explore.functionsPerNight': [
    'Funciones por noche',
    'El presupuesto: usa el límite semanal de Claude de la cuenta, el mismo del trabajo de día.',
    'funciones',
  ],
  'preview.prepareData': ['Preparar datos para probar', `Un agente lee ${words.change.the} y deja los datos para probarlo, además de los seeds.`, ''],
  'preview.prepareDataAlways': [
    'Preparar datos siempre',
    `Aunque los pasos de prueba pidan solo los seeds base. Apagado, el agente corre solo cuando hace falta: si los pasos piden datos, si ${words.change.the} no los trae o si se pidió algo al levantarla.`,
    '',
  ],
  'preview.ttlMinutes': [
    'Cuánto vive una preview',
    `Desde que se levanta; después se pausa con sus datos. 0: hasta /preview stop o que se cierre ${words.change.the}.`,
    'min',
  ],
  'preview.maxPerWorkspace': ['Previews a la vez', 'Por workspace; con el cupo lleno, se pausa la más vieja.', 'por workspace'],
  'apps.maxUp': [
    'Aplicaciones a la vez',
    'En toda la instalación: previews, prototipos, reproducciones y exploraciones. Una preview pausa la más vieja; lo demás espera su turno.',
    'en total',
  ],
});
// The emails ronin sends the team (#174, stage 4), each person choosing theirs repo by repo.
export const events = (words: Words) =>
  [
    ['pedido-equipo', 'Pedido para el equipo', `Un pedido o un error del portal que pasa al equipo, con su ${words.issue.one}.`],
    ['pedido-revisar', 'Pedido para revisar', `${capital(words.change.the)} que ronin abrió para un pedido espera la aprobación de alguien.`],
    [
      'pedido-prioritario',
      'Pedido prioritario',
      'Alguien aprobó un pedido como prioritario y espera que un dev decida. A quien recibe «Pedido para revisar» ya le llega, marcado como prioritario.',
    ],
    ['reunion', 'Propuestas de una reunión', 'ronin terminó de leer unas notas y hay propuestas para aprobar.'],
    ['bloqueo', 'Bloqueos', `${capital(words.issue.a)} o ${words.change.a} de ronin necesita a alguien (docs/BLOCKING.md).`],
  ] as const;
// What a member does in a workspace (#713), never more than GitHub gives.
export const ROLES = {
  todo: ['Todo', 'notas, aprobar y las acciones del tablero'],
  reuniones: ['Reuniones', 'subir notas y aprobar lo que propone una reunión'],
  lectura: ['Lectura', 'ver el tablero, sin cambiar nada'],
  ninguno: ['Sin acceso', 'no ve los repositorios'],
} as const;
export type Role = keyof typeof ROLES;
export const roleName = (role: Role) => ROLES[role][0];

export const word = (value: Value | null | undefined) =>
  value === true ? 'sí' : value === false ? 'no' : value === '' ? '(lo que diga Claude)' : String(value);
export const repoShort = (repo: string) => repo.split('/')[1] ?? repo;
// "General · portal.dailyLimit" reads as the setting's name.
export const what = (w: string, words: Words) => {
  const named = settings(words);
  return w.replace(/^(\S+) · ([\w.]+)$/, (m, sec: string, key: string) => (named[key] ? `${sec} · ${named[key][0]}` : m));
};
export const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
export const since = (iso: string | undefined) => (iso ? `hace ${short(Date.now() - Date.parse(iso))}` : 'nunca');

export const appKey = (a: Grant) => `${a.repo}:${a.app}`;
export const appLabel = (apps: PortalApp[] | undefined, grant: Grant) => {
  const app = apps?.find((a) => appKey(a) === appKey(grant));
  return app ? `${app.org} · ${app.name}` : `${grant.repo} · ${grant.app} (ya no está en el portal)`;
};
export function portalStatus(u: PortalUser): [string, string] {
  if (u.disabled) return ['idle', 'desactivada'];
  if (!u.hasPassword) return u.link && Date.parse(u.link.expiresAt) > Date.now() ? ['warn', 'invitada'] : ['crit', 'invitación vencida'];
  return ['ok', 'activa'];
}

// Ajustes → Workspaces → <workspace> → Agente y modelos (#1137).
export interface ModelsPageAgent {
  id: string;
  name: string;
  integration: string;
  account: string;
  default: boolean;
  levels: LevelMap;
  missing: Level[];
}
export interface TaskLevel {
  task: string;
  integration: string;
  level: Level;
  ronin: boolean;
}
export interface ModelsPage {
  slug: string;
  name: string;
  level: Level;
  agents: ModelsPageAgent[];
  exceptions: TaskLevel[];
  tasks: string[];
}
