import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { recordChange, SettingsError } from '@platform/config/settings-store.js';
import { EVENTS, eventsOf, isEvent } from '@platform/notify/notifications.js';
import type { Member } from './types.js';
import { readMember, withMember } from './team-store.js';
import { renameAccount } from './dashboard-accounts.js';
import { notificationsOf } from './users.js';

// Mi perfil (#834, from Ajustes in workspaces): what each person says about
// themselves and which emails they get, only their own.
//   POST /api/settings/profile        { name?, linear?: { key, id }, jira?: { key, id } }: `key`, a workspace's slug
//   POST /api/settings/notifications  { repo, event, on }: one of their own emails

export type Profile = Pick<Member, 'name' | 'email' | 'linear' | 'jira'>;

// A Linear team or a JIRA project the person can say who they are in
// (workspaces/tracker-people.ts reads them): its key is a workspace's slug.
export interface TrackerChoice {
  key: string;
  name: string;
  repos: string[];
  people: Array<{ id: string; name: string }>;
}

const NAME_MAX = 120;

const profile = (m: Member | undefined): Profile => ({
  ...(m?.name ? { name: m.name } : {}),
  ...(m?.email ? { email: m.email } : {}),
  ...(m?.linear ? { linear: m.linear } : {}),
  ...(m?.jira ? { jira: m.jira } : {}),
});

export async function profileOf(login: string): Promise<Profile> {
  return profile(await readMember(login));
}

const TRACKER_NAMES = { linear: 'Linear', jira: 'JIRA' } as const;
export type Tracker = keyof typeof TRACKER_NAMES;
const TRACKERS = Object.keys(TRACKER_NAMES) as Tracker[];

// Who they are in a workspace's tracker: the change to their profile, and what to record.
function choosePerson(m: Member, tracker: Tracker, body: unknown, teams: TrackerChoice[]): { key: string; what: string; from: string; to: string } | null {
  const name = TRACKER_NAMES[tracker];
  // `repo` is what the page sent before #713.
  const { key, repo, id } = (body ?? {}) as { key?: unknown; repo?: unknown; id?: unknown };
  const team = teams.find((t) => t.key === (key ?? repo));
  if (!team) throw new SettingsError(`Ese workspace no tiene ${name}, o no lo ves.`);

  const person = id === null || id === '' ? null : team.people.find((x) => x.id === id);
  if (person === undefined) throw new SettingsError(`Esa persona no está en el ${tracker === 'linear' ? 'equipo' : 'proyecto'} de ${name}.`);

  const chosen = { ...(m[tracker] ?? {}) };
  const was = (chosen[team.key] ?? team.repos.map((r) => chosen[r]).find(Boolean))?.name ?? '—';
  // A workspace's replaces what was chosen repo by repo in it.
  for (const r of team.repos) if (r !== team.key) delete chosen[r];
  if (person) chosen[team.key] = { id: person.id, name: person.name };
  else delete chosen[team.key];
  if (Object.keys(chosen).length) m[tracker] = chosen;
  else delete m[tracker];

  return was === (person?.name ?? '—') ? null : { key: team.key, what: `Perfil · ${name} de ${team.name}`, from: was, to: person?.name ?? '—' };
}

// POST /api/settings/profile: only the person's own. An empty name clears it.
// `chosen`: told of each tracker where they said who they are.
export async function saveProfile(
  login: string,
  body: Record<string, unknown>,
  choices: Partial<Record<Tracker, TrackerChoice[]>>,
  chosen: (tracker: Tracker, workspace: string) => Promise<unknown> = async () => {},
): Promise<unknown> {
  // One email per person (#663): the one they enter with, which only an
  // admin changes, in Usuarios.
  if (body.email !== undefined) throw new SettingsError('Tu correo lo cambia un administrador, en Ajustes → Usuarios.', { status: 403 });
  if (body.name !== undefined && (typeof body.name !== 'string' || body.name.trim().length > NAME_MAX))
    throw new SettingsError(`El nombre puede tener hasta ${NAME_MAX} caracteres.`);

  const changes: Array<{ what: string; from: string; to: string }> = [];
  const said: Array<{ tracker: Tracker; workspace: string }> = [];
  const saved = await withMember(
    login,
    (m) => {
      if (typeof body.name === 'string') {
        const name = body.name.trim();
        if ((m.name ?? '') !== name) changes.push({ what: 'Perfil · nombre', from: m.name ?? '—', to: name || '—' });
        if (name) m.name = name;
        else delete m.name;
      }

      for (const tracker of TRACKERS) {
        if (body[tracker] === undefined) continue;

        const change = choosePerson(m, tracker, body[tracker], choices[tracker] ?? []);
        if (change) changes.push({ what: change.what, from: change.from, to: change.to });
        if (change && change.to !== '—') said.push({ tracker, workspace: change.key });
      }

      return profile(m);
    },
    { create: true },
  );
  // One name per person (#663): their account's too.
  if (typeof body.name === 'string' && body.name.trim())
    await renameAccount(login, body.name).catch((error) => log.error(`equipo: no se pudo poner el nombre de la cuenta de ${login}`, error));
  for (const change of changes) await recordChange({ login, ...change });
  // Their choice is saved whatever happens with the works that waited for it.
  for (const { tracker, workspace } of said)
    await chosen(tracker, workspace).catch((error: unknown) => log.error(`perfil: no se pudieron asignar los trabajos de ${login} en ${workspace}`, error));

  return { perfil: saved!.result };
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
  const done = await withMember(
    login,
    (m) => {
      const before = eventsOf(m, entry.productRepo, entry);
      const after = EVENTS.filter((e) => (e === event ? on : before.includes(e)));
      m.notify = { ...(m.notify ?? {}), [entry.productRepo]: after };

      return { changed: before.includes(event) !== on, member: m };
    },
    { create: true },
  );
  if (done!.result.changed)
    await recordChange({ login, what: `Notificaciones · ${entry.productRepo} · ${EVENT_NAME[event]}`, from: on ? 'no' : 'sí', to: on ? 'sí' : 'no' });

  return { notificaciones: notificationsOf(done!.result.member, entries) };
}
