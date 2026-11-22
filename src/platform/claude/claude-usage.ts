import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { sql } from 'kysely';
import { log } from '../logger.js';
import { logsDir } from '../agents/run-files.js';
import { getDb, type Db } from '../db/db.js';
import { writeFileAtomicSync } from '../fs/atomic-json.js';
import { recordClaudeQuota } from '../integrations/claude/quota.js';

// Each Claude account's last known usage, for the dashboard's status bar
// (#65). The source is the rate_limit_event every
// `claude -p --output-format stream-json` run emits near its start: the
// account's 5-hour and weekly windows, as a fraction used and when each
// resets. Nothing is asked of Anthropic on top of the runs ronin already
// does, so an account without recent runs shows an old figure — with its
// measuredAt, so the page can say how old.
//
// Not used: the endpoint Claude Code's /usage reads (/api/oauth/usage). It's
// undocumented, and with an expired access token it would have to refresh it,
// racing Claude Code itself over the same .credentials.json.
//
// With DATABASE_URL (#235, stage 3.5), in the tables claude_usage (the last
// measurement of each account) and claude_usage_history instead of
// logs/usage/.

export interface UsageWindow {
  utilization: number; // 0..1
  resetsAt: string; // ISO
}

// The windows a subscription's limit can run out in: the 5-hour session
// and the week.
export type ClaudeWindow = 'five_hour' | 'seven_day';

export interface AccountUsage {
  account: string;
  claudeConfigDir: string;
  measuredAt: string;
  status?: string;
  fiveHour?: UsageWindow;
  sevenDay?: UsageWindow;
  // Set when a run ended on AgentQuotaError, or a rate_limit_event
  // said 'rejected': the account has no quota until limitResetAt, when the
  // window that ran out (limitWindow) resets (#508). Cleared by the next
  // measurement that isn't rejected.
  limitHitAt?: string;
  limitResetAt?: string;
  limitWindow?: ClaudeWindow;
  // Nothing said when it comes back: limitResetAt is when to try again.
  limitResetEstimated?: true;
}

// What the run that hit the limit knew of it: the window its notice named
// ("session limit", "weekly limit"), a reset it gave, the windows of its
// own rate_limit_event.
export interface LimitHint {
  window?: ClaudeWindow;
  resetAt?: string;
  fiveHour?: UsageWindow;
  sevenDay?: UsageWindow;
}

export interface LimitReset {
  resetAt: string;
  window?: ClaudeWindow;
  estimated?: true;
}

// With nothing that says when the quota comes back (a spend limit, a run
// cut before any measurement), try again in an hour.
export const UNKNOWN_LIMIT_RETRY_MS = 3_600_000;

// When an account that hit its limit has quota again: the reset it was
// given; else the reset of the window that ran out — the one its notice
// named, or the fullest one of the last measurement; else an hour from now.
// Only resets still ahead count: a window that already reset can't be the
// one that ran out.
export function limitResetOf(usage: Pick<AccountUsage, 'fiveHour' | 'sevenDay'> | null, hint: LimitHint, now = new Date()): LimitReset {
  const ahead = (iso: string | undefined) => Boolean(iso && Date.parse(iso) > now.getTime());
  const windows: Record<ClaudeWindow, UsageWindow | undefined> = {
    five_hour: hint.fiveHour ?? usage?.fiveHour,
    seven_day: hint.sevenDay ?? usage?.sevenDay,
  };
  if (hint.resetAt && ahead(hint.resetAt)) return { resetAt: hint.resetAt, ...(hint.window ? { window: hint.window } : {}) };

  const named = hint.window ? windows[hint.window] : undefined;
  if (hint.window && named && ahead(named.resetsAt)) return { resetAt: named.resetsAt, window: hint.window };

  // The fullest window; at a tie, the one that resets later.
  const fullest = (['five_hour', 'seven_day'] as const)
    .filter((w) => ahead(windows[w]?.resetsAt))
    .sort((a, b) => windows[b]!.utilization - windows[a]!.utilization || Date.parse(windows[b]!.resetsAt) - Date.parse(windows[a]!.resetsAt))[0];
  if (fullest && !hint.window) return { resetAt: windows[fullest]!.resetsAt, window: fullest };

  return { resetAt: new Date(now.getTime() + UNKNOWN_LIMIT_RETRY_MS).toISOString(), ...(hint.window ? { window: hint.window } : {}), estimated: true };
}

// A rate_limit_event that says the account is out ('rejected'), unless it
// may go on paying for extra usage: what it says of the reset.
function rejectedLimit(info: any): LimitHint | null {
  if (info?.status !== 'rejected' || info?.overageStatus === 'allowed') return null;

  const type = typeof info.rateLimitType === 'string' ? info.rateLimitType : '';
  const window: ClaudeWindow | undefined = type === 'five_hour' ? 'five_hour' : type.startsWith('seven_day') ? 'seven_day' : undefined;
  const resetAt = typeof info.resetsAt === 'number' ? new Date(info.resetsAt * 1000).toISOString() : undefined;
  return { ...(window ? { window } : {}), ...(resetAt ? { resetAt } : {}) };
}

// What a rate_limit_event's status says of the limit, for the run that
// reads it (integrations/claude/process.ts): null while there's quota.
export function rateLimitHint(info: any): LimitHint | null {
  const rejected = rejectedLimit(info);
  if (!rejected) return null;

  const windows = info?.unifiedWindows ?? {};
  const fiveHour = usageWindowOf(windows.five_hour);
  const sevenDay = usageWindowOf(windows.seven_day);
  return { ...rejected, ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}) };
}

const limitFields = (hitAt: Date, reset: LimitReset) => ({
  limitHitAt: hitAt.toISOString(),
  limitResetAt: reset.resetAt,
  ...(reset.window ? { limitWindow: reset.window } : {}),
  ...(reset.estimated ? { limitResetEstimated: true as const } : {}),
});

// ".claude-northwind" → "northwind": the config dirs are named after the
// account they log into (repos.json). An empty dir is Claude Code's default.
export function accountName(claudeConfigDir: string): string {
  if (!claudeConfigDir) return 'default';
  return basename(claudeConfigDir).replace(/^\.?claude-?/, '') || 'default';
}

function usagePath(account: string): string {
  return join(logsDir(), 'usage', `${account}.json`);
}

// Every measurement too, one line each, oldest first: how full each window
// got before it reset, for the subscription's use in Métricas. Its own
// folder, so the readers of usage/*.json never take it for an account.
export const usageHistoryPath = (account: string) => join(logsDir(), 'usage', 'history', `${account}.jsonl`);

export interface UsageMeasurement {
  at: string;
  status?: string;
  fiveHour?: UsageWindow;
  sevenDay?: UsageWindow;
  // The run that hit the account's limit, instead of a measurement.
  limitHit?: true;
}

function appendHistory(account: string, entry: UsageMeasurement): void {
  mkdirSync(join(logsDir(), 'usage', 'history'), { recursive: true });
  appendFileSync(usageHistoryPath(account), `${JSON.stringify(entry)}\n`);
}

// Oldest first; a line that can't be read (cut by a crash) is skipped.
export function readUsageHistory(account: string): UsageMeasurement[] {
  let text: string;
  try {
    text = readFileSync(usageHistoryPath(account), 'utf8');
  } catch {
    return [];
  }
  const entries: UsageMeasurement[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as UsageMeasurement);
    } catch {
      // Half a line.
    }
  }
  return entries;
}

// Every account's last measurement, by name.
export async function listUsage(): Promise<AccountUsage[]> {
  const db = getDb();
  if (db) return (await db.selectFrom('claude_usage').select('data').orderBy('account').execute()).map((r) => r.data as AccountUsage);
  const dir = join(logsDir(), 'usage');
  if (!existsSync(dir)) return [];
  const usage: AccountUsage[] = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    try {
      usage.push(JSON.parse(readFileSync(join(dir, file), 'utf8')) as AccountUsage);
    } catch {
      // Being replaced right now; the next read has it.
    }
  }
  return usage.sort((a, b) => a.account.localeCompare(b.account));
}

// An account's measurements, oldest first.
export async function usageHistory(account: string): Promise<UsageMeasurement[]> {
  const db = getDb();
  if (!db) return readUsageHistory(account);
  return (await db.selectFrom('claude_usage_history').select('data').where('account', '=', account).orderBy('at').orderBy('id').execute()).map(
    (r) => r.data as UsageMeasurement,
  );
}

export async function putUsage(db: Db, usage: AccountUsage): Promise<void> {
  const data = JSON.stringify(usage);
  await db
    .insertInto('claude_usage')
    .values({ account: usage.account, data })
    .onConflict((oc) => oc.column('account').doUpdateSet({ data, updated_at: sql<string>`now()` }))
    .execute();
}

export async function addUsageHistory(db: Db, account: string, entry: UsageMeasurement): Promise<void> {
  await db
    .insertInto('claude_usage_history')
    .values({ account, at: entry.at, data: JSON.stringify(entry) })
    .execute();
}

// A window of a rate_limit_event, as it's kept: its reset as ISO.
export function usageWindowOf(raw: any): UsageWindow | undefined {
  if (typeof raw?.utilization !== 'number' || typeof raw?.resetsAt !== 'number') return undefined;
  return { utilization: raw.utilization, resetsAt: new Date(raw.resetsAt * 1000).toISOString() };
}

// Written whole and renamed into place: the dashboard never reads half a file.
function write(usage: AccountUsage): void {
  writeFileAtomicSync(usagePath(usage.account), `${JSON.stringify(usage, null, 2)}\n`);
}

export function readAccountUsage(account: string): AccountUsage | null {
  try {
    return JSON.parse(readFileSync(usagePath(account), 'utf8')) as AccountUsage;
  } catch {
    return null;
  }
}

// Never throws (nor rejects): a usage figure that can't be written must
// never fail the run that reported it.
export async function recordRateLimit(claudeConfigDir: string, info: any, now = new Date()): Promise<void> {
  try {
    const windows = info?.unifiedWindows ?? {};
    const usage: AccountUsage = {
      account: accountName(claudeConfigDir),
      claudeConfigDir,
      measuredAt: now.toISOString(),
      ...(typeof info?.status === 'string' ? { status: info.status } : {}),
    };
    const fiveHour = usageWindowOf(windows.five_hour);
    const sevenDay = usageWindowOf(windows.seven_day);
    if (fiveHour) usage.fiveHour = fiveHour;
    if (sevenDay) usage.sevenDay = sevenDay;

    // Out of quota, from claude itself: until the window it names resets.
    const rejected = rejectedLimit(info);
    if (rejected) Object.assign(usage, limitFields(now, limitResetOf(usage, rejected, now)));

    const entry: UsageMeasurement | null =
      fiveHour || sevenDay
        ? { at: usage.measuredAt, ...(usage.status ? { status: usage.status } : {}), ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}) }
        : null;
    const db = getDb();
    if (db) {
      await putUsage(db, usage);
      if (entry) await addUsageHistory(db, usage.account, entry);
    } else {
      write(usage);
      if (entry) appendHistory(usage.account, entry);
    }
    // Its quota, into the registry (#508): out while rejected, else available.
    await recordClaudeQuota(usage);
  } catch (error) {
    log.error('no se pudo guardar el uso de la cuenta de Claude', error);
  }
}

// The account's limit, hit by a run: until when, from what the run knew
// and the account's last measurement. Never throws: without a place to
// write it, it still says when.
export async function recordUsageLimitHit(claudeConfigDir: string, hint: LimitHint = {}, now = new Date()): Promise<LimitReset> {
  const account = accountName(claudeConfigDir);
  let reset = limitResetOf(null, hint, now);
  try {
    reset = await recordLimit(account, claudeConfigDir, hint, now);
  } catch (error) {
    log.error('no se pudo guardar el límite de uso de la cuenta de Claude', error);
  }
  // Out until then, in the registry (#508), even when the usage couldn't be written.
  await recordClaudeQuota({ account, claudeConfigDir, measuredAt: now.toISOString(), ...limitFields(now, reset) });
  return reset;
}

async function recordLimit(account: string, claudeConfigDir: string, hint: LimitHint, now: Date): Promise<LimitReset> {
  const db = getDb();
  if (db) {
    const previous = (await db.selectFrom('claude_usage').select('data').where('account', '=', account).executeTakeFirst())?.data as AccountUsage | undefined;
    const reset = limitResetOf(previous ?? null, hint, now);
    const fields = limitFields(now, reset);
    // On top of the last measurement, in one statement: a measurement of
    // another run landing meanwhile is never lost. The fields of an
    // older limit go first, so none of them outlives this one.
    const first = JSON.stringify({ account, claudeConfigDir, measuredAt: now.toISOString(), ...fields });
    await db
      .insertInto('claude_usage')
      .values({ account, data: first })
      .onConflict((oc) =>
        oc.column('account').doUpdateSet({
          data: sql<string>`(claude_usage.data - 'limitWindow' - 'limitResetEstimated') || ${JSON.stringify(fields)}::jsonb`,
          updated_at: sql<string>`now()`,
        }),
      )
      .execute();
    await addUsageHistory(db, account, { at: now.toISOString(), limitHit: true });
    return reset;
  }

  const previous = readAccountUsage(account);
  const reset = limitResetOf(previous, hint, now);
  const { limitWindow: _w, limitResetEstimated: _e, ...rest } = previous ?? { account, claudeConfigDir, measuredAt: now.toISOString() };
  write({ ...rest, ...limitFields(now, reset) });
  appendHistory(account, { at: now.toISOString(), limitHit: true });
  return reset;
}
