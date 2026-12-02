import { sql, type Kysely } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { Database } from '@platform/db/schema.js';
import type { Member, TeamFile } from './types.js';
import { personOfLogin } from './people.js';

// The team in the database (#663): what people.json kept, read and written
// as the same TeamFile, so whoever uses readTeam/withTeam (team.ts) doesn't
// change. Each person is a user (their name, email and Linear), found by
// their username in ronin, the login they enter with (people.ts); their
// place in the team, a row of team_members by that login.

type Querier = Kysely<Database>;

const SETTINGS = ['entrada', 'porDefecto', 'workspaceDefaults'] as const;

export async function readTeamDb(db: Querier): Promise<TeamFile> {
  const [rows, settings] = await Promise.all([
    db
      .selectFrom('team_members')
      .innerJoin('users', 'users.id', 'team_members.user_id')
      .select([
        'team_members.login',
        'team_members.role',
        'team_members.repos',
        'team_members.workspaces',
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
      ...(Object.keys(r.workspaces).length ? { workspaces: r.workspaces as Member['workspaces'] } : {}),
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

// The person a login is (#663): by their username in ronin (people.ts).
const userOf = personOfLogin;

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
      workspaces: JSON.stringify(member.workspaces ?? {}),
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

// The team read, changed and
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
