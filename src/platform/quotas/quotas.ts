import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'kysely';
import { log } from '../logger.js';
import { logsDir } from '../agents/run-files.js';
import { getDb } from '../db/db.js';
import { writeFileAtomicSync } from '../fs/atomic-json.js';
import { listUsage, limitResetOf, type AccountUsage, type ClaudeWindow } from '../claude/claude-usage.js';

// The quota registry (#508): one place that knows, for each thing ronin
// spends, whether there is quota now, and when it comes back. Fed by what
// ronin already sees, without asking anyone on top:
//
//   claude:<account>     each Claude account (claude-usage.ts): the
//                        rate_limit_event of every run, and the run the
//                        limit stopped. The account is named after its
//                        claudeConfigDir, like the agent connections the
//                        model's import creates (key `claude:<account>`).
//   github-api:<login>   the GitHub API, for ronin's own token: the
//                        X-RateLimit-* and Retry-After of each answer, and
//                        GraphQL's RATE_LIMITED (github/rate-limit.ts).
//   actions:<owner/name> a repo's GitHub Actions minutes: a job GitHub
//                        didn't start for billing (github.ts, domains/ci/
//                        quota.ts). Out until the 1st of next month.
//
// quotaFor() is what decides whether something may launch (#508's next
// part, and S3's planner after): 'exhausted' is the only state that
// stops it. 'unknown' — never measured — doesn't: ronin doesn't wait on
// what it hasn't seen run out. An exhausted quota whose resetAt passed is
// available again without anyone writing it.
//
// Claude's state comes from claude_usage, which already has it; the rest
// is kept in the table quotas (one document per resource) or, without
// DATABASE_URL, in logs/quotas/.

export type QuotaKind = 'claude' | 'github-api' | 'actions';
export type QuotaState = 'available' | 'exhausted' | 'unknown';

export interface Quota {
  resource: string;
  kind: QuotaKind;
  // The account, the login or the repo.
  name: string;
  state: QuotaState;
  // When it comes back; only while exhausted.
  resetAt?: string;
  // resetAt is a guess (nothing said when): the time to try again, not a fact.
  resetEstimated?: true;
  // Claude: the window that ran out.
  window?: ClaudeWindow;
  // What said so: 'rate_limit_event', 'claude-run', 'headers', 'graphql', 'gh', 'ci'.
  source: string;
  measuredAt?: string;
  // The GitHub API: what's left of the hour's calls, from its last answer.
  remaining?: number;
  limit?: number;
  // Actions: the label of ronin's runner while it takes the repo's CI.
  hostedBy?: string;
}

// What a source tells the registry about a resource that isn't Claude's.
export interface QuotaRecord {
  resource: string;
  state: 'available' | 'exhausted';
  source: string;
  measuredAt: string;
  resetAt?: string;
  resetEstimated?: true;
  remaining?: number;
  limit?: number;
  hostedBy?: string;
}

export const claudeQuotaKey = (account: string) => `claude:${account}`;
export const githubApiQuotaKey = (login: string) => `github-api:${login.toLowerCase()}`;
export const actionsQuotaKey = (repo: string) => `actions:${repo.toLowerCase()}`;

function parseKey(resource: string): { kind: QuotaKind; name: string } | null {
  const at = resource.indexOf(':');
  const kind = resource.slice(0, at);
  if (at <= 0 || !['claude', 'github-api', 'actions'].includes(kind)) return null;
  return { kind: kind as QuotaKind, name: resource.slice(at + 1) };
}

// An account's quota, from its last measurement.
export function claudeQuota(usage: AccountUsage, now = new Date()): Quota {
  const base = { resource: claudeQuotaKey(usage.account), kind: 'claude' as const, name: usage.account, measuredAt: usage.measuredAt };
  if (!usage.limitHitAt) return { ...base, state: 'available', source: 'rate_limit_event' };

  // A limit marked before #508 has no resetAt of its own: the windows it
  // was measured with say when.
  const reset = usage.limitResetAt
    ? {
        resetAt: usage.limitResetAt,
        ...(usage.limitWindow ? { window: usage.limitWindow } : {}),
        ...(usage.limitResetEstimated ? { estimated: true as const } : {}),
      }
    : limitResetOf(usage, {}, new Date(usage.limitHitAt));
  if (Date.parse(reset.resetAt) <= now.getTime()) return { ...base, state: 'available', source: 'claude-run' };

  return {
    ...base,
    state: 'exhausted',
    resetAt: reset.resetAt,
    ...(reset.estimated ? { resetEstimated: true as const } : {}),
    ...(reset.window ? { window: reset.window } : {}),
    source: usage.status === 'rejected' && !usage.limitResetEstimated ? 'rate_limit_event' : 'claude-run',
  };
}

function quotaOfRecord(record: QuotaRecord, now: Date): Quota {
  const { kind, name } = parseKey(record.resource) ?? { kind: 'github-api' as const, name: record.resource };
  const { resource, state, source, measuredAt, resetAt, resetEstimated, remaining, limit, hostedBy } = record;
  const measured = { ...(remaining !== undefined ? { remaining } : {}), ...(limit !== undefined ? { limit } : {}), ...(hostedBy ? { hostedBy } : {}) };
  const expired = state === 'exhausted' && (!resetAt || Date.parse(resetAt) <= now.getTime());
  if (state === 'available' || expired) return { resource, kind, name, state: 'available', source, measuredAt, ...(expired ? {} : measured) };

  return { resource, kind, name, state, resetAt, ...(resetEstimated ? { resetEstimated } : {}), source, measuredAt, ...measured };
}

const quotasDir = () => join(logsDir(), 'quotas');
const quotaPath = (resource: string) => join(quotasDir(), `${encodeURIComponent(resource)}.json`);

// Only the quotas: the notices (noticeOnce) live next to them.
async function readRecords(): Promise<QuotaRecord[]> {
  return (await readAll()).filter((r) => parseKey(r.resource) !== null);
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
  const key = parseKey(resource);
  if (key?.kind === 'claude') {
    const usage = (await listUsage()).find((u) => u.account === key.name);
    return usage ? claudeQuota(usage, now) : { resource, kind: 'claude', name: key.name, state: 'unknown', source: 'none' };
  }

  const record = await readRecord(resource);
  if (record) return quotaOfRecord(record, now);

  return { resource, kind: key?.kind ?? 'github-api', name: key?.name ?? resource, state: 'unknown', source: 'none' };
}

// Every resource with something on record: the Claude accounts first, then
// the GitHub API, then each repo's Actions; each by name.
export async function listQuotas(now = new Date()): Promise<Quota[]> {
  const order: QuotaKind[] = ['claude', 'github-api', 'actions'];
  const quotas = [...(await listUsage()).map((u) => claudeQuota(u, now)), ...(await readRecords()).map((r) => quotaOfRecord(r, now))];
  return quotas.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name));
}

// The 1st of next month, 00:00 UTC: when GitHub gives Actions its minutes back.
export function nextMonthStart(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

// A repo whose Actions minutes ran out: until the month ends.
export async function recordActionsExhausted(repo: string, opts: { hostedBy?: string } = {}, now = new Date()): Promise<void> {
  await recordQuota({
    resource: actionsQuotaKey(repo),
    state: 'exhausted',
    source: 'ci',
    measuredAt: now.toISOString(),
    resetAt: nextMonthStart(now),
    ...(opts.hostedBy ? { hostedBy: opts.hostedBy } : {}),
  });
}

// Whether to say something about a quota that waits (#508): once per key
// and reset, across ticks and processes, not on every pass that finds it
// still out. A key's notice lasts until `until`; the expired ones are
// cleared as new ones are written. Never throws: when it can't tell, it
// says yes.
export async function noticeOnce(key: string, until: string, now = new Date()): Promise<boolean> {
  const resource = `notice:${key}`;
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
    .filter((r) => r.resource.startsWith('notice:') && (!r.resetAt || Date.parse(r.resetAt) <= now.getTime()))
    .map((r) => r.resource);
  if (!expired.length) return;

  const db = getDb();
  if (db) {
    await db.deleteFrom('quotas').where('resource', 'in', expired).execute();
    return;
  }

  for (const resource of expired) rmSync(quotaPath(resource), { force: true });
}
