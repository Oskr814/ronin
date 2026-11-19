import { readFile, rename, rm, stat } from 'node:fs/promises';
import { sql, type Kysely } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { Database } from '@platform/db/schema.js';
import { log } from '@platform/logger.js';
import type { Member, TeamFile } from './team.js';

// The team in the database (#663): what people.json kept, read and written
// as the same TeamFile, so whoever uses readTeam/withTeam (team.ts) doesn't
// change. Each person is a user (their name, email and Linear), found by
// the GitHub login they enter with today, as «Mis cuentas» finds them
// (my-accounts.ts's userOfLogin); their place in the team, a row of
// team_members by that login. people.json is only imported, at the API's
// start (importPeopleFile), like repos.json (#677).

type Querier = Kysely<Database>;

const SETTINGS = ['entrada', 'porDefecto'] as const;

export async function readTeamDb(db: Querier): Promise<TeamFile> {
  const [rows, settings] = await Promise.all([
    db
      .selectFrom('team_members')
      .innerJoin('users', 'users.id', 'team_members.user_id')
      .select([
        'team_members.login',
        'team_members.role',
        'team_members.repos',
        'team_members.notify',
        'team_members.added_by',
        'team_members.added_at',
        'team_members.last_seen_at',
        'users.name',
        'users.email',
        'users.linear',
      ])
      .orderBy('team_members.login')
      .execute(),
    db.selectFrom('team_settings').select(['key', 'value']).execute(),
  ]);
  const team: TeamFile = { people: {} };
  for (const r of rows) {
    const member: Member = {
      // A user the import made has their login for a name: no name of their own.
      ...(r.name && r.name !== r.login ? { name: r.name } : {}),
      ...(r.email ? { email: r.email } : {}),
      ...(r.linear && Object.keys(r.linear).length ? { linear: r.linear } : {}),
      // A member is the default: only an admin says it.
      ...(r.role === 'admin' ? { role: 'admin' as const } : {}),
      ...(Object.keys(r.repos).length ? { repos: r.repos as Member['repos'] } : {}),
      ...(r.added_by ? { addedBy: r.added_by } : {}),
      ...(r.added_at ? { addedAt: new Date(r.added_at).toISOString() } : {}),
      ...(r.last_seen_at ? { lastSeenAt: new Date(r.last_seen_at).toISOString() } : {}),
      ...(Object.keys(r.notify).length ? { notify: r.notify as Member['notify'] } : {}),
    };
    team.people[r.login] = member;
  }
  for (const s of settings) if ((SETTINGS as readonly string[]).includes(s.key)) Object.assign(team, { [s.key]: s.value });
  return team;
}

// The user a login is: by their GitHub identity, as «Mis cuentas» and the
// model's import find them; a new one if nobody has it.
async function userOf(trx: Querier, login: string): Promise<string> {
  const lower = login.toLowerCase();
  const found = await trx
    .selectFrom('identity_accounts')
    .select('user_id')
    .where('integration', '=', 'github')
    .where('site', '=', '')
    .where((eb) => eb.or([eb('external_id', '=', lower), eb('external_id', '=', login), eb('login', '=', login), eb('login', '=', lower)]))
    .executeTakeFirst();
  if (found) return found.user_id;
  const { id } = await trx.insertInto('users').values({ name: login }).returning('id').executeTakeFirstOrThrow();
  await trx.insertInto('identity_accounts').values({ user_id: id, integration: 'github', site: '', external_id: lower, login: lower }).execute();
  return id;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Only what changed from `before`: the people added or changed, the ones
// gone (their place in the team; the person stays), and the settings.
export async function writeTeamDb(trx: Querier, before: TeamFile, after: TeamFile): Promise<void> {
  for (const [login, member] of Object.entries(after.people)) {
    if (same(before.people[login], member)) continue;
    const userId = await userOf(trx, login);
    await trx
      .updateTable('users')
      .set({ name: member.name || login, email: member.email ?? null, linear: member.linear ? JSON.stringify(member.linear) : null })
      .where('id', '=', userId)
      .execute();
    const row = {
      login,
      role: member.role ?? 'member',
      repos: JSON.stringify(member.repos ?? {}),
      notify: JSON.stringify(member.notify ?? {}),
      added_by: member.addedBy ?? null,
      added_at: member.addedAt ?? null,
      last_seen_at: member.lastSeenAt ?? null,
    };
    await trx
      .insertInto('team_members')
      .values({ user_id: userId, ...row })
      .onConflict((oc) => oc.column('user_id').doUpdateSet(row))
      .execute();
  }
  const gone = Object.keys(before.people).filter((login) => !(login in after.people));
  if (gone.length) await trx.deleteFrom('team_members').where('login', 'in', gone).execute();
  for (const key of SETTINGS) {
    if (same(before[key], after[key])) continue;
    if (after[key] === undefined) await trx.deleteFrom('team_settings').where('key', '=', key).execute();
    else
      await trx
        .insertInto('team_settings')
        .values({ key, value: JSON.stringify(after[key]) })
        .onConflict((oc) => oc.column('key').doUpdateSet({ value: JSON.stringify(after[key]) }))
        .execute();
  }
}

// people.json's withJson, in the database: the team read, changed and
// written inside one transaction, one at a time (a lock of the
// transaction), so two changes never undo each other.
export async function withTeamDb<R>(db: Db, fn: (team: TeamFile) => R | Promise<R>): Promise<R> {
  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtext('ronin:team'))`.execute(trx);
    const before = await readTeamDb(trx);
    const team = structuredClone(before);
    const result = await fn(team);
    team.people ??= {};
    await writeTeamDb(trx, before, team);
    return result;
  });
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

// people.json into the database, at the start (#663), as repos.json
// (platform/config/repos-store.ts): the first time (no
// `<file>.importado` yet) the file is the team; after that only the people
// the base doesn't have go in. Kept, renamed, as a backup; one that brought
// nothing goes.
export async function importPeopleFile(db: Db, path: string): Promise<{ added: string[]; first: boolean } | null> {
  if (!(await exists(path))) return null;
  const file = JSON.parse(await readFile(path, 'utf8')) as TeamFile;
  file.people ??= {};
  const first = !(await exists(`${path}.importado`));
  const added = await withTeamDb(db, (team) => {
    const now = Object.keys(team.people);
    const fresh = Object.keys(file.people).filter((login) => !(login in team.people));
    if (first) {
      Object.assign(team.people, file.people);
      for (const key of SETTINGS) if (file[key] !== undefined) Object.assign(team, { [key]: file[key] });
      return Object.keys(file.people).filter((login) => !now.includes(login));
    }
    for (const login of fresh) team.people[login] = file.people[login]!;
    return fresh;
  });
  if (!first && !added.length) {
    await rm(path);
    return { added, first };
  }
  const backup = first ? `${path}.importado` : `${path}.importado-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  await rename(path, backup);
  log.info(`equipo: ${path} importado a la base (${added.length} personas nuevas); queda como ${backup}`);
  return { added, first };
}
