import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UNKNOWN_LIMIT_RETRY_MS } from '@platform/claude/claude-usage.js';
import { agentQuotaKey } from '@platform/agents/agent-names.js';
import { log } from '@platform/logger.js';
import { quotaRecord, recordQuota, type QuotaRecord } from '@platform/quotas/quotas.js';

// A Codex account's quota (#921), in the quota registry, under
// codex:<account>. Two things write it:
//
//   - What codex measured (#1004): every response of OpenAI carries the
//     account's windows, and codex keeps the last of them in the run's
//     session (sessions/…/rollout-<id>.jsonl, the token_count events), or
//     sends them to a conversation (account/rateLimits/updated). Nothing is
//     asked of OpenAI on top of the runs ronin already does.
//   - The run the limit stopped, with the reset its notice gives or, without
//     one, a time to try again.
//
// The windows aren't fixed: a paid plan has 5 hours and a week, a free one
// a single window of 30 days. Each goes as codex gave it, with its length.

export const codexQuotaKey = (account: string) => agentQuotaKey('codex', account);

export interface CodexWindow {
  utilization: number; // 0..1; may go over 1
  minutes: number | null;
  resetsAt: string | null; // ISO
}

export interface CodexRateLimits {
  windows: CodexWindow[];
  plan?: string;
  // OpenAI said the limit was reached (rate_limit_reached_type).
  reached?: string;
}

// The details of a codex:<account> record that the status bar reads.
export interface CodexQuotaDetail {
  windows?: CodexWindow[];
  plan?: string;
}

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

// A window as the session writes it (used_percent, window_minutes,
// resets_at) or as the app-server sends it (usedPercent,
// windowDurationMins, resetsAt).
function windowOf(raw: any): CodexWindow | null {
  const used = num(raw?.used_percent ?? raw?.usedPercent);
  if (used === null) return null;

  const minutes = num(raw.window_minutes ?? raw.windowDurationMins);
  const resets = num(raw.resets_at ?? raw.resetsAt);
  return { utilization: used / 100, minutes, resetsAt: resets === null ? null : new Date(resets * 1000).toISOString() };
}

// A rate-limit snapshot of codex, in either spelling. Only the account's
// own limit (limit_id codex): codex also keeps those of single models.
export function codexRateLimitsOf(raw: any): CodexRateLimits | null {
  if (!raw || typeof raw !== 'object') return null;

  const id = raw.limit_id ?? raw.limitId;
  if (id && id !== 'codex') return null;

  const windows = [windowOf(raw.primary), windowOf(raw.secondary)].filter((w): w is CodexWindow => w !== null);
  const plan = raw.plan_type ?? raw.planType;
  const reached = raw.rate_limit_reached_type ?? raw.rateLimitReachedType;
  if (!windows.length && !reached) return null;

  return { windows, ...(typeof plan === 'string' ? { plan } : {}), ...(typeof reached === 'string' ? { reached } : {}) };
}

// The session file of a run, under <home>/sessions/<y>/<m>/<d>/.
async function sessionFile(dir: string, id: string, depth = 0): Promise<string | null> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith(`${id}.jsonl`)) return path;
    if (entry.isDirectory() && depth < 4) {
      const found = await sessionFile(path, id, depth + 1);
      if (found) return found;
    }
  }

  return null;
}

// The last windows a run's session wrote, or null. Never throws.
export async function readSessionRateLimits(codexHome: string, sessionId: string): Promise<CodexRateLimits | null> {
  try {
    const file = await sessionFile(join(codexHome, 'sessions'), sessionId);
    if (!file) return null;

    const lines = (await readFile(file, 'utf8')).split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i]!.includes('"rate_limits"')) continue;

      const limits = codexRateLimitsOf(JSON.parse(lines[i]!)?.payload?.rate_limits);
      if (limits) return limits;
    }
  } catch (error) {
    log.error(`no se pudo leer la cuota de la sesión de Codex ${sessionId}`, error);
  }

  return null;
}

export interface CodexTokens {
  input: number;
  output: number;
  cached: number;
}

// What a session has used since it began, as its last token_count says.
// Zero without a session file or without any count. Never throws.
export async function readSessionTokens(homes: string[], sessionId: string): Promise<CodexTokens> {
  const none = { input: 0, output: 0, cached: 0 };
  try {
    for (const home of homes) {
      const file = await sessionFile(join(home, 'sessions'), sessionId);
      if (!file) continue;

      const lines = (await readFile(file, 'utf8')).split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i]!.includes('"total_token_usage"')) continue;

        const total = JSON.parse(lines[i]!)?.payload?.info?.total_token_usage;
        if (total) return { input: num(total.input_tokens) ?? 0, output: num(total.output_tokens) ?? 0, cached: num(total.cached_input_tokens) ?? 0 };
      }

      return none;
    }
  } catch (error) {
    log.error(`no se pudieron leer los tokens de la sesión de Codex ${sessionId}`, error);
  }

  return none;
}

// While it's out, when it comes back: the last reset of the full windows,
// or of any if OpenAI only said it was reached; '' if none says when.
// undefined while there's quota.
function outUntil(limits: CodexRateLimits): string | undefined {
  const full = limits.windows.filter((w) => w.utilization >= 1);
  if (!full.length && !limits.reached) return undefined;

  const resets = (full.length ? full : limits.windows).flatMap((w) => (w.resetsAt ? [w.resetsAt] : [])).sort();
  return resets.at(-1) ?? '';
}

export function codexUsageRecord(account: string, limits: CodexRateLimits, source: string, now = new Date()): QuotaRecord {
  const detail = { windows: limits.windows, ...(limits.plan ? { plan: limits.plan } : {}) };
  const base = { resource: codexQuotaKey(account), source, measuredAt: now.toISOString(), ...detail };
  const until = outUntil(limits);
  if (until === undefined) return { ...base, state: 'available' };

  // Out without a reset: try again as with a limit that didn't say when.
  if (!until || Date.parse(until) <= now.getTime())
    return { ...base, state: 'exhausted', resetAt: new Date(now.getTime() + UNKNOWN_LIMIT_RETRY_MS).toISOString(), resetEstimated: true };

  return { ...base, state: 'exhausted', resetAt: until };
}

// The windows last measured, to keep them when a record doesn't bring any.
async function lastDetail(account: string): Promise<CodexQuotaDetail> {
  const previous = await quotaRecord(codexQuotaKey(account)).catch(() => null);
  return {
    ...(Array.isArray(previous?.windows) ? { windows: previous.windows as CodexWindow[] } : {}),
    ...(typeof previous?.plan === 'string' ? { plan: previous.plan } : {}),
  };
}

// A sparse update (the app-server's) on top of the last measurement: the
// windows it leaves out stay, while they haven't reset.
export function mergeSparse(limits: CodexRateLimits, last: CodexQuotaDetail, now = new Date()): CodexRateLimits {
  const kept = (last.windows ?? []).filter((w) => !limits.windows.some((n) => n.minutes === w.minutes) && w.resetsAt && Date.parse(w.resetsAt) > now.getTime());
  const windows = [...limits.windows, ...kept].sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity));
  const plan = limits.plan ?? last.plan;

  return { ...limits, windows, ...(plan ? { plan } : {}) };
}

// What codex measured of the account. Never throws, like recordQuota.
export async function recordCodexUsage(account: string, limits: CodexRateLimits, source: string, opts: { sparse?: boolean; now?: Date } = {}): Promise<void> {
  const now = opts.now ?? new Date();
  const merged = opts.sparse ? mergeSparse(limits, await lastDetail(account), now) : limits;
  await recordQuota(codexUsageRecord(account, merged, source, now));
}

// Never throws, like recordQuota. Returns the reset it wrote.
export async function recordCodexLimit(account: string, resetAt: string | undefined, now = new Date()): Promise<{ resetAt: string; estimated: boolean }> {
  const reset = resetAt ?? new Date(now.getTime() + UNKNOWN_LIMIT_RETRY_MS).toISOString();
  await recordQuota({
    ...(await lastDetail(account)),
    resource: codexQuotaKey(account),
    state: 'exhausted',
    source: 'codex-run',
    measuredAt: now.toISOString(),
    resetAt: reset,
    ...(resetAt ? {} : { resetEstimated: true as const }),
  });

  return { resetAt: reset, estimated: !resetAt };
}
