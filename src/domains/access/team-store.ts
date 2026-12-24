import { sql, type Kysely } from 'kysely';
import { getDb } from '@platform/db/db.js';
import type { Database } from '@platform/db/schema.js';
import type { Member, Team } from './types.js';
import type { Role } from './team.js';
import { personOfLogin } from './people.js';

// The team in the database (#663, #834): each person is a user (their name,
// email and Linear), found by their username in ronin, the login they enter
// with (people.ts); their place in the team, a row of team_members by that
// login; and each workspace's default role, in team_settings. Read whole,
// for the few who are; written one person at a time, with their row locked,
// so two changes to the same person never undo each other.

type Querier = Kysely<Database>;

const memberColumns = [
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
  'users.jira',
] as const;

type MemberRow = {
  login: string;
  role: string;
  repos: Record<string, unknown>;
  workspaces: Record<string, unknown>;
  notify: Record<string, string[]>;
  added_by: string | null;
  added_at: Date | null;
  last_seen_at: Date | null;
  name: string | null;
  email: string | null;
  linear: unknown;
  jira: unknown;
};

const filled = (value: Record<string, unknown> | null | undefined) => (value && Object.keys(value).length ? value : undefined);

function memberOf(r: MemberRow): Member {
  const linear = filled(r.linear as Record<string, unknown> | null) as Member['linear'];
  const jira = filled(r.jira as Record<string, unknown> | null) as Member['jira'];
  const workspaces = filled(r.workspaces) as Member['workspaces'];
  const repos = filled(r.repos) as Member['repos'];
  const notify = filled(r.notify) as Member['notify'];

  return {
    // A user made for a login has it for a name: no name of their own.
    ...(r.name && r.name !== r.login ? { name: r.name } : {}),
    ...(r.email ? { email: r.email } : {}),
    ...(linear ? { linear } : {}),
    ...(jira ? { jira } : {}),
    // A member is the default: only an admin says it.
    ...(r.role === 'admin' ? { role: 'admin' as const } : {}),
    ...(workspaces ? { workspaces } : {}),
    ...(repos ? { repos } : {}),
    ...(r.added_by ? { addedBy: r.added_by } : {}),
    ...(r.added_at ? { addedAt: new Date(r.added_at).toISOString() } : {}),
    ...(r.last_seen_at ? { lastSeenAt: new Date(r.last_seen_at).toISOString() } : {}),
    ...(notify ? { notify } : {}),
  };
}

const members = (db: Querier) => db.selectFrom('team_members').innerJoin('users', 'users.id', 'team_members.user_id').select(memberColumns);

async function defaultsOf(db: Querier): Promise<Record<string, Role>> {
  const row = await db.selectFrom('team_settings').select('value').where('key', '=', 'workspaceDefaults').executeTakeFirst();

  return (row?.value as Record<string, Role> | undefined) ?? {};
}

export async function readTeam(db: Querier = getDb()): Promise<Team> {
  const [rows, workspaceDefaults] = await Promise.all([members(db).orderBy('team_members.login').execute(), defaultsOf(db)]);
  const people: Record<string, Member> = {};
  for (const r of rows) people[r.login] = memberOf(r as MemberRow);

  return { people, workspaceDefaults };
}

// One person of the team, or undefined.
export async function readMember(login: string, db: Querier = getDb()): Promise<Member | undefined> {
  const row = await members(db).where('team_members.login', '=', login).executeTakeFirst();

  return row ? memberOf(row as MemberRow) : undefined;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Changes one person: `fn` gets them and changes them in place; what changed
// is written, in users and in their row. Without `create`, someone who
// isn't in the team is null and nothing is written; with it, they join.
export async function withMember<R>(
  login: string,
  fn: (member: Member) => R | Promise<R>,
  opts: { create?: boolean; db?: Querier } = {},
): Promise<{ result: R } | null> {
  const db = opts.db ?? getDb();

  return db.transaction().execute(async (trx) => {
    const row = await members(trx).where('team_members.login', '=', login).forUpdate('team_members').executeTakeFirst();
    if (!row && !opts.create) return null;

    const before: Member = row ? memberOf(row as MemberRow) : {};
    const member = structuredClone(before);
    const result = await fn(member);
    const userId = await personOfLogin(trx, login);
    const who = (m: Member) => [m.name, m.email, m.linear, m.jira];
    if (!row || !same(who(before), who(member)))
      await trx
        .updateTable('users')
        .set({
          name: member.name || login,
          email: member.email ?? null,
          linear: member.linear ? JSON.stringify(member.linear) : null,
          jira: member.jira ? JSON.stringify(member.jira) : null,
        })
        .where('id', '=', userId)
        .execute();

    const values = {
      login,
      role: member.role ?? 'member',
      repos: JSON.stringify(member.repos ?? {}),
      workspaces: JSON.stringify(member.workspaces ?? {}),
      notify: JSON.stringify(member.notify ?? {}),
      added_by: member.addedBy ?? null,
      added_at: member.addedAt ?? null,
      last_seen_at: member.lastSeenAt ?? null,
    };
    if (!row || !same(before, member))
      await trx
        .insertInto('team_members')
        .values({ user_id: userId, ...values })
        .onConflict((oc) => oc.column('user_id').doUpdateSet(values))
        .execute();

    return { result };
  });
}

// Takes them off the team; the person stays. False when they weren't in it.
export async function removeMember(login: string, db: Querier = getDb()): Promise<boolean> {
  const gone = await db.deleteFrom('team_members').where('login', '=', login).executeTakeFirst();

  return Number(gone.numDeletedRows) > 0;
}

// A workspace's default role; returns the one it had.
export async function setDefaultRole(slug: string, role: Role, db: Querier = getDb()): Promise<Role | undefined> {
  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtext('ronin:team-defaults'))`.execute(trx);
    const defaults = await defaultsOf(trx);
    const before = defaults[slug];
    const value = JSON.stringify({ ...defaults, [slug]: role });
    await trx
      .insertInto('team_settings')
      .values({ key: 'workspaceDefaults', value })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value }))
      .execute();

    return before;
  });
}
