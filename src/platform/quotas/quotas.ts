import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'kysely';
import { log } from '../logger.js';
import { logsDir } from '../agents/run-files.js';
import { getDb } from '../db/db.js';
import { writeFileAtomicSync } from '../fs/atomic-json.js';

// The quota registry (#508): one place that keeps, for each thing ronin
// spends, whether there is quota now and when it comes back. It knows no
// integration: each one works out its own quota and writes it here, under
// a resource `<kind>:<name>` of its own (S3, #501):
//
//   claude:<account>     a Claude account (integrations/claude/quota.ts),
//                        from the rate_limit_event of every run and the run
//                        the limit stopped. Named like its agent connection.
//   github-api:<login>   the GitHub API for ronin's own token, and
//   actions:<owner/name> a repo's Actions minutes (integrations/github/
//                        quota.ts).
//
// The registry only keeps them, says what each is now and gates on them
// (gate.ts). quotaFor() is what decides whether something may launch:
// 'exhausted' is the only state that stops it. 'unknown' — never measured —
// doesn't: ronin doesn't wait on what it hasn't seen run out. An exhausted
// quota whose resetAt passed is available again without anyone writing it.
//
// In the table quotas (one document per resource) or, without
// DATABASE_URL, in logs/quotas/.

export type QuotaState = 'available' | 'exhausted' | 'unknown';

// What every integration says of a quota. On top, the details of its own
// (a Claude account's window, the calls left of the GitHub API), which the
// registry keeps without reading them.
interface QuotaCore {
  resource: string;
  // The resource's prefix: claude, github-api, actions.
  kind: string;
  // The account, the login or the repo.
  name: string;
  state: QuotaState;
  // When it comes back; only while exhausted.
  resetAt?: string;
  // resetAt is a guess (nothing said when): the time to try again, not a fact.
  resetEstimated?: true;
  // What said so: 'rate_limit_event', 'claude-run', 'headers', 'ci'…
  source: string;
  measuredAt?: string;
}

export type Quota = QuotaCore & { readonly [detail: string]: unknown };

// What an integration writes about one of its resources.
export type QuotaRecord = {
  resource: string;
  state: 'available' | 'exhausted';
  source: string;
  measuredAt: string;
  resetAt?: string;
  resetEstimated?: true;
} & { readonly [detail: string]: unknown };

const NOTICE = 'notice';

function parseKey(resource: string): { kind: string; name: string } | null {
  const at = resource.indexOf(':');
  if (at <= 0) return null;

  return { kind: resource.slice(0, at), name: resource.slice(at + 1) };
}

const isQuotaResource = (resource: string) => {
  const key = parseKey(resource);
  return key !== null && key.kind !== NOTICE;
};

// What the record says now. An exhausted one whose reset passed is
// available, without the details of when it ran out.
function quotaOfRecord(record: QuotaRecord, now: Date): Quota {
  const { kind, name } = parseKey(record.resource) ?? { kind: 'unknown', name: record.resource };
  const { resource, state, source, measuredAt, resetAt, resetEstimated, ...detail } = record;
  const expired = state === 'exhausted' && (!resetAt || Date.parse(resetAt) <= now.getTime());
  if (expired) return { resource, kind, name, state: 'available', source, measuredAt };
  if (state === 'available') return { ...detail, resource, kind, name, state, source, measuredAt };

  return { ...detail, resource, kind, name, state, resetAt, ...(resetEstimated ? { resetEstimated } : {}), source, measuredAt };
}

const quotasDir = () => join(logsDir(), 'quotas');
const quotaPath = (resource: string) => join(quotasDir(), `${encodeURIComponent(resource)}.json`);

// Only the quotas: the notices (noticeOnce) live next to them.
async function readRecords(): Promise<QuotaRecord[]> {
  return (await readAll()).filter((r) => isQuotaResource(r.resource));
}

async function readAll(): Promise<QuotaRecord[]> {
  const db = getDb();
  if (db) return (await db.selectFrom('quotas').select('data').orderBy('resource').execute()).map((r) => r.data as QuotaRecord);

  let files: string[];
  try {
    files = readdirSync(quotasDir()).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const records: QuotaRecord[] = [];
  for (const file of files.sort()) {
    try {
      records.push(JSON.parse(readFileSync(join(quotasDir(), file), 'utf8')) as QuotaRecord);
    } catch {
      // Being replaced right now; the next read has it.
    }
  }
  return records;
}

async function readRecord(resource: string): Promise<QuotaRecord | null> {
  const db = getDb();
  if (db) return ((await db.selectFrom('quotas').select('data').where('resource', '=', resource).executeTakeFirst())?.data as QuotaRecord | undefined) ?? null;

  try {
    return JSON.parse(readFileSync(quotaPath(resource), 'utf8')) as QuotaRecord;
  } catch {
    return null;
  }
}

// Never throws (nor rejects): a quota that can't be written must never
// fail the call that saw it.
export async function recordQuota(record: QuotaRecord): Promise<void> {
  try {
    const db = getDb();
    if (db) {
      const data = JSON.stringify(record);
      await db
        .insertInto('quotas')
        .values({ resource: record.resource, data })
        .onConflict((oc) => oc.column('resource').doUpdateSet({ data, updated_at: sql<string>`now()` }))
        .execute();
      return;
    }

    writeFileAtomicSync(quotaPath(record.resource), `${JSON.stringify(record, null, 2)}\n`);
  } catch (error) {
    log.error(`no se pudo guardar la cuota de ${record.resource}`, error);
  }
}

// One resource's quota now. A resource nobody measured is 'unknown'.
export async function quotaFor(resource: string, now = new Date()): Promise<Quota> {
  const record = await readRecord(resource);
  if (record) return quotaOfRecord(record, now);

  const { kind, name } = parseKey(resource) ?? { kind: 'unknown', name: resource };
  return { resource, kind, name, state: 'unknown', source: 'none' };
}

// Every resource with something on record, by kind and then by name.
export async function listQuotas(now = new Date()): Promise<Quota[]> {
  const quotas = (await readRecords()).map((r) => quotaOfRecord(r, now));
  return quotas.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

// Whether to say something about a quota that waits (#508): once per key
// and reset, across ticks and processes, not on every pass that finds it
// still out. A key's notice lasts until `until`; the expired ones are
// cleared as new ones are written. Never throws: when it can't tell, it
// says yes.
export async function noticeOnce(key: string, until: string, now = new Date()): Promise<boolean> {
  const resource = `${NOTICE}:${key}`;
  try {
    const previous = await readRecord(resource);
    if (previous?.resetAt === until && Date.parse(until) > now.getTime()) return false;

    await recordQuota({ resource, state: 'exhausted', source: 'notice', measuredAt: now.toISOString(), resetAt: until });
    await clearNotices(now);
  } catch (error) {
    log.error(`no se pudo anotar el aviso ${key}`, error);
  }
  return true;
}

async function clearNotices(now: Date): Promise<void> {
  const expired = (await readAll())
    .filter((r) => r.resource.startsWith(`${NOTICE}:`) && (!r.resetAt || Date.parse(r.resetAt) <= now.getTime()))
    .map((r) => r.resource);
  if (!expired.length) return;

  const db = getDb();
  if (db) {
    await db.deleteFrom('quotas').where('resource', 'in', expired).execute();
    return;
  }

  for (const resource of expired) rmSync(quotaPath(resource), { force: true });
}
