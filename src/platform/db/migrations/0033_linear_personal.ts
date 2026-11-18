import { sql, type Kysely } from 'kysely';

// A Linear connection with an API key writes as the key's person (#501,
// B6c): its reflections go out through the outbox, which needs the
// connection's actor. The ones made before said none.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`update connections set actor_profile = 'personal' where integration = 'linear' and credential_kind = 'api_key' and actor_profile is null`.execute(
    db,
  );
}

export async function down(): Promise<void> {}
