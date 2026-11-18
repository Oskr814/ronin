import { sql, type Kysely } from 'kysely';

// «Mis cuentas» (#617): each person's own account in an integration
// (GitHub, Linear…), connected with a token of theirs, sealed with
// RONIN_CONNECTIONS_KEY. With it ronin acts as them from the dashboard:
// approving, merging, commenting. One per person, integration and site.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('person_accounts')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('user_id', 'bigint', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('integration', 'text', (c) => c.notNull())
    .addColumn('site', 'text', (c) => c.notNull().defaultTo(''))
    // Who the token is in that integration: their id and login there.
    .addColumn('account_id', 'text', (c) => c.notNull())
    .addColumn('account_login', 'text')
    .addColumn('token_sealed', 'text', (c) => c.notNull())
    // What the integration says of the token: its scopes and when it expires.
    .addColumn('scopes', 'text')
    .addColumn('expires_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('checked_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('person_accounts_one', ['user_id', 'integration', 'site'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('person_accounts').execute();
}
