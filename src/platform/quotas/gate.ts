import { config } from '../config/config.js';
import { activeRepo, type RepoEntry } from '../agents/repo-context.js';
import { loadRepos } from '../config/repos.js';
import { accountName, UNKNOWN_LIMIT_RETRY_MS } from '../claude/claude-usage.js';
import { ClaudeUsageLimitError } from '../claude/claude-runner.js';
import { log } from '../logger.js';
import { setReviewStatus } from '../github/github.js';
import { claudeQuotaKey, type ClaudeQuota } from '../integrations/claude/quota.js';
import { githubApiQuotaKey } from '../integrations/github/quota.js';
import { noticeOnce, quotaFor, type Quota } from './quotas.js';

// The quota gate (#508): what everything that launches an agent asks first.
// An exhausted quota means the work doesn't start, costs no attempt, and
// waits until its reset; S3's planner asks the same question. Built on the
// registry (quotas.ts): only 'exhausted' closes it — what was never
// measured doesn't wait.
//
// runAgentTask asks it for every agent run (requireClaudeQuota), before
// preparing anything: a run it stops leaves no worktree and no run record,
// and throws the same ClaudeUsageLimitError a run the limit cut throws
// (`gated`), so each caller reacts to both the same way.

export interface LaunchCheck {
  ok: boolean;
  quota: Quota;
}

// A registry it can't read lets the work through, as one that never
// measured anything: the run itself still meets the limit if there is one.
export async function canLaunch(resource: string, now = new Date()): Promise<LaunchCheck> {
  try {
    const quota = await quotaFor(resource, now);
    return { ok: quota.state !== 'exhausted', quota };
  } catch (error) {
    log.error(`no se pudo leer la cuota de ${resource}; se lanza igual`, error);
    return { ok: true, quota: { resource, kind: resource.split(':')[0], name: resource, state: 'unknown', source: 'none' } };
  }
}

function repoOrNone(): RepoEntry | null {
  try {
    return activeRepo();
  } catch {
    return null;
  }
}

// The Claude account a repo's agents run on: its claudeConfigDir, or the default.
// Outside a repo, the default account.
export function claudeResourceOf(entry: Pick<RepoEntry, 'claudeConfigDir'> | null = repoOrNone()): string {
  return claudeQuotaKey(accountName(entry?.claudeConfigDir ?? config.claudeConfigDir ?? ''));
}

// The error a launch gets while the active repo's account is out (gated),
// or null while it has quota. Said in the log once per reset, not on every
// task that finds it.
export async function quotaWait(now = new Date()): Promise<ClaudeUsageLimitError | null> {
  const { ok, quota: found } = await canLaunch(claudeResourceOf(), now);
  if (ok) return null;

  const quota = found as ClaudeQuota;

  const resetAt = quota.resetAt!;
  if (await noticeOnce(quota.resource, resetAt, now)) {
    log.info(
      `la cuenta de Claude ${quota.name} no tiene cuota hasta ${resetAt}${quota.window ? ` (${quota.window})` : ''}: ronin no lanza sus agentes hasta entonces`,
    );
  }
  return new ClaudeUsageLimitError(`la cuenta de Claude ${quota.name} no tiene cuota: se retoma ${resumeText(resetAt, now)}`, {
    resetAt,
    ...(quota.window ? { window: quota.window } : {}),
    ...(quota.resetEstimated ? { estimated: true } : {}),
    gated: true,
  });
}

// Whether a repo's Claude account is out now, for what launches workers
// for many repos at once (the tick's sweeps).
export async function repoQuotaOut(repo: string, now = new Date()): Promise<boolean> {
  const entry = (await loadRepos()).find((e) => e.productRepo.toLowerCase() === repo.toLowerCase());
  if (!entry) return false;

  return !(await canLaunch(claudeResourceOf(entry), now)).ok;
}

// ronin's GitHub API out of calls: the quota, or null while there are
// some. Said in the log once per reset.
export async function githubWait(now = new Date()): Promise<Quota | null> {
  const { ok, quota } = await canLaunch(githubApiQuotaKey(config.githubLogin), now);
  if (ok) return null;

  if (await noticeOnce(quota.resource, quota.resetAt!, now)) {
    log.info(`la API de GitHub de ${quota.name} no tiene llamadas hasta ${quota.resetAt}: el tick no la recorre hasta entonces`);
  }
  return quota;
}

// Throws it: what runAgentTask asks before every run.
export async function requireClaudeQuota(now = new Date()): Promise<void> {
  const waiting = await quotaWait(now);
  if (waiting) throw waiting;
}

export function isQuotaWait(error: unknown): error is ClaudeUsageLimitError {
  return error instanceof ClaudeUsageLimitError;
}

// When the quota comes back, in words, in the team's timezone: "hoy a las
// 14:30", "mañana a las 09:00", "el lunes 27 a las 10:00". Without a reset,
// "cuando vuelva la cuota".
export function resumeText(iso: string | undefined, now = new Date()): string {
  if (!iso) return 'cuando vuelva la cuota';

  const tz = config.exploreTimezone;
  const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: tz });
  const at = new Date(iso);
  const time = at.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz });
  if (day(at) === day(now)) return `hoy a las ${time}`;
  if (day(at) === day(new Date(now.getTime() + 86_400_000))) return `mañana a las ${time}`;

  return `el ${at.toLocaleDateString('es', { weekday: 'long', day: 'numeric', timeZone: tz })} a las ${time}`;
}

// For a status on GitHub or a line in a log: what the work waits on.
export function quotaWaitText(error: ClaudeUsageLimitError, now = new Date()): string {
  return `Espera cuota de Claude: se retoma ${resumeText(error.resetAt, now)}`;
}

// A caller's own line about the work that waits: only for a run the limit
// cut, since the gate already said it once for the ones it stopped.
export function logQuotaWait(what: string, error: ClaudeUsageLimitError): void {
  if (!error.gated) log.info(`${what}: se agotó la cuota de Claude; se retoma ${resumeText(error.resetAt)}`);
}

// A PR's status says its work waits on the quota, and until when: pending,
// never an error. Once per head, context and reset, not on every pass.
export async function postQuotaWait(
  prNumber: number,
  error: ClaudeUsageLimitError,
  opts: { sha?: string; context?: string } = {},
  now = new Date(),
): Promise<void> {
  const until = error.resetAt ?? new Date(now.getTime() + UNKNOWN_LIMIT_RETRY_MS).toISOString();
  const key = `status:${activeRepo().productRepo}#${prNumber}:${opts.context ?? 'ronin/review'}:${opts.sha ?? ''}`;
  if (!(await noticeOnce(key, until, now))) return;

  await setReviewStatus(prNumber, 'pending', quotaWaitText(error, now), opts);
}
