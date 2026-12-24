import type { RepoEntry } from '@platform/agents/repo-context.js';
import { config } from '../config/config.js';
import { activeRepo } from '../agents/repo-context.js';
import { repoAgentResource } from '../agents/repo-agent.js';
import { loadRepos } from '../config/repos.js';
import { UNKNOWN_LIMIT_RETRY_MS } from '../claude/claude-usage.js';
import { AgentQuotaError } from '../agents/errors.js';
import { log } from '../logger.js';
import { codeOf } from '../integrations/registry/code-of.js';
import { type ClaudeQuota } from '../integrations/claude/quota.js';
import { missingProgram, programRetryAt } from '../agents/program/programs.js';
import { agentAccountText } from '../agents/agent-names.js';
import { githubApiQuotaKey } from '../integrations/github/quota.js';
import { noticeOnce, quotaFor, type Quota } from './quotas.js';

// The quota gate (#508): what everything that launches an agent asks first.
// An exhausted quota means the work doesn't start, costs no attempt, and
// waits until its reset; S3's planner asks the same question. Built on the
// registry (quotas.ts): only 'exhausted' closes it — what was never
// measured doesn't wait.
//
// runAgentTask asks it for every agent run (requireAgentQuota), before
// preparing anything: a run it stops leaves no worktree and no run record,
// and throws the same AgentQuotaError a run the limit cut throws
// (`gated`), so each caller reacts to both the same way.

export interface LaunchCheck {
  ok: boolean;
  quota: Quota;
}

// A registry it can't read lets the work through, as one that never
// measured anything: the run itself still meets the limit if there is one.
export async function canLaunch(resource: string, now = new Date()): Promise<LaunchCheck> {
  // Without its program (#1381) nothing of that agent starts, whatever its quota.
  const kind = resource.split(':')[0]!;
  if (missingProgram(kind)) {
    const name = resource.slice(kind.length + 1);
    const resetAt = (await programRetryAt(kind, now)).toISOString();
    return { ok: false, quota: { resource, kind, name, state: 'exhausted', source: 'program', reason: 'program', resetAt, resetEstimated: true } };
  }

  try {
    const quota = await quotaFor(resource, now);
    return { ok: quota.state !== 'exhausted', quota };
  } catch (error) {
    log.error(`no se pudo leer la cuota de ${resource}; se lanza igual`, error);
    return { ok: true, quota: { resource, kind: resource.split(':')[0], name: resource, state: 'unknown', source: 'none' } };
  }
}

// The error a launch gets while the active repo's account is out (gated),
// or null while it has quota. Said in the log once per reset, not on every
// task that finds it.
export async function quotaWait(now = new Date()): Promise<AgentQuotaError | null> {
  const { ok, quota: found } = await canLaunch(repoAgentResource(), now);
  if (ok) return null;

  const quota = found as ClaudeQuota;
  const who = agentAccountText(quota.kind, quota.name);

  const resetAt = quota.resetAt!;
  if (quota.reason === 'program') {
    const program = missingProgram(quota.kind) ?? quota.kind;
    if (await noticeOnce(`program:${quota.kind}`, resetAt, now)) log.info(`${program} no está instalado: sus tareas esperan`);

    return new AgentQuotaError(`${program} no está instalado: se retoma al terminar de instalarlo`, {
      resetAt,
      estimated: true,
      gated: true,
      reason: 'program',
    });
  }
  // Its login, lost (#921): agent-login.ts already said it, once.
  if (quota.reason === 'login') {
    const hint = typeof quota.hint === 'string' ? quota.hint : '';
    return new AgentQuotaError(`${who} no tiene sesión: se vuelve a probar ${resumeText(resetAt, now)}. ${hint}`.trim(), {
      resetAt,
      estimated: true,
      gated: true,
      reason: 'login',
      ...(hint ? { hint } : {}),
    });
  }
  if (await noticeOnce(quota.resource, resetAt, now)) {
    log.info(`${who} no tiene cuota hasta ${resetAt}${quota.window ? ` (${quota.window})` : ''}: ronin no lanza sus agentes hasta entonces`);
  }
  return new AgentQuotaError(`${who} no tiene cuota: se retoma ${resumeText(resetAt, now)}`, {
    resetAt,
    ...(quota.window ? { window: quota.window } : {}),
    ...(quota.resetEstimated ? { estimated: true } : {}),
    gated: true,
  });
}

// Whether a repo's agent account is out now, for what launches workers
// for many repos at once (the tick's sweeps).
// `entryOf`: the entry as it runs, when it's with another agent connection (#1302).
export async function repoQuotaOut(repo: string, now = new Date(), entryOf?: (entry: RepoEntry) => Promise<RepoEntry>): Promise<boolean> {
  const found = (await loadRepos()).find((e) => e.productRepo.toLowerCase() === repo.toLowerCase());
  if (!found) return false;

  const entry = entryOf ? await entryOf(found) : found;
  return !(await canLaunch(repoAgentResource(entry), now)).ok;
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
export async function requireAgentQuota(now = new Date()): Promise<void> {
  const waiting = await quotaWait(now);
  if (waiting) throw waiting;
}

export function isQuotaWait(error: unknown): error is AgentQuotaError {
  return error instanceof AgentQuotaError;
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

const INSTALLED = 'al terminar de instalarlo';

// Until when a conversation waits, and what it says of it.
export const answersWhen = (error: AgentQuotaError, now = new Date()): string => (error.reason === 'program' ? INSTALLED : resumeText(error.resetAt, now));
export const waitNotice = (until: string): string =>
  `${until === INSTALLED ? 'El agente todavía no está instalado' : 'Sin cuota del agente'}: el mensaje espera y ronin responde ${until}.`;

// For a status on GitHub or a line in a log: what the work waits on.
export function quotaWaitText(error: AgentQuotaError, now = new Date()): string {
  if (error.reason === 'login') return `Espera que se vuelva a iniciar sesión en el agente: se vuelve a probar ${resumeText(error.resetAt, now)}`;
  if (error.reason === 'program') return 'Espera que termine de instalarse el agente';
  if (error.reason === 'model') return `Espera que se elija otro modelo para su nivel: se vuelve a probar ${resumeText(error.resetAt, now)}`;

  return `Espera cuota del agente: se retoma ${resumeText(error.resetAt, now)}`;
}

// A caller's own line about the work that waits: only for a run the limit
// cut, since the gate already said it once for the ones it stopped.
export function logQuotaWait(what: string, error: AgentQuotaError): void {
  if (error.gated) return;

  if (error.reason === 'login') log.info(`${what}: el agente no tiene sesión; se vuelve a probar ${resumeText(error.resetAt)}`);
  else if (error.reason === 'model') log.info(`${what}: ${error.message}`);
  else log.info(`${what}: se agotó la cuota del agente; se retoma ${resumeText(error.resetAt)}`);
}

// A PR's status says its work waits on the quota, and until when: pending,
// never an error. Once per head, context and reset, not on every pass.
// Informational: one that doesn't go out is only logged.
export async function postQuotaWait(prNumber: number, error: AgentQuotaError, opts: { sha?: string; context?: string } = {}, now = new Date()): Promise<void> {
  const until = error.resetAt ?? new Date(now.getTime() + UNKNOWN_LIMIT_RETRY_MS).toISOString();
  const key = `status:${activeRepo().productRepo}#${prNumber}:${opts.context ?? 'ronin/review'}:${opts.sha ?? ''}`;
  if (!(await noticeOnce(key, until, now))) return;

  const name = opts.context ?? 'ronin/review';
  try {
    const repo = await codeOf(activeRepo().productRepo);
    await repo.code.setStatus(repo.change(prNumber), {
      name,
      state: 'pending',
      description: quotaWaitText(error, now),
      ...(opts.sha ? { commitSha: opts.sha } : {}),
    });
  } catch (failure) {
    log.error(`postQuotaWait(${prNumber}, ${name}) falló`, failure);
  }
}
