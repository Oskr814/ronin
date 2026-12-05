import { sql, type Kysely } from 'kysely';

// General only in the database, with fewer knobs (#840): what went back to
// the code is no longer read, and its saved values go. The record of changes
// (settings_log) keeps them.
const KEPT = [
  'dashboard.sessionDays',
  'portal.dailyLimit',
  'portal.priorityDailyLimit',
  'portal.sessionDays',
  'portal.remindHours',
  'portal.expireHours',
  'tick.intervalMinutes',
  'tick.concurrency',
  'explore.timezone',
  'explore.nightWindow',
  'explore.functionsPerNight',
  'preview.prepareData',
  'preview.ttlMinutes',
  'preview.maxPerRepo',
];

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`delete from settings where not (key = any(${KEPT}))`.execute(db);
}

// What was deleted doesn't come back: the code ignores those keys anyway.
export async function down(): Promise<void> {}
