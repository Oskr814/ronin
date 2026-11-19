import { sql, type Kysely } from 'kysely';

// A person's username in ronin (#663): the login they enter the dashboard
// with, unique, their own and not their GitHub login (#617). Until now the
// person was found by a GitHub account with that same login, and one with
// no GitHub got one made up. Filled once with the logins people use ronin
// with: the team's (team_members) and the accounts' that enter the
// dashboard (portal_users), each on the person their GitHub identity of
// that login already was, or a new one. The people the model only knows
// from GitHub (an issue's author) have none.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table users add column login text`.execute(db);
  await sql`create unique index users_login on users (lower(login))`.execute(db);

  // The team: its row says who the person is.
  await sql`
    update users set login = lower(tm.login)
    from team_members tm
    where tm.user_id = users.id and users.login is null`.execute(db);

  // The accounts that enter the dashboard and aren't the team's yet: on the
  // person with that GitHub login, if nobody has the login already.
  await sql`
    update users set login = lower(pu.data->>'login')
    from portal_users pu
    join identity_accounts ia on ia.integration = 'github' and ia.site = '' and (ia.external_id = lower(pu.data->>'login') or ia.login = lower(pu.data->>'login'))
    where ia.user_id = users.id and users.login is null and pu.data->>'login' is not null
      and not exists (select 1 from users u2 where lower(u2.login) = lower(pu.data->>'login'))`.execute(db);
  await sql`
    insert into users (name, login)
    select coalesce(nullif(pu.data->>'name', ''), pu.data->>'login'), lower(pu.data->>'login')
    from portal_users pu
    where pu.data->>'login' is not null
      and not exists (select 1 from users u where lower(u.login) = lower(pu.data->>'login'))`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index users_login`.execute(db);
  await sql`alter table users drop column login`.execute(db);
}
