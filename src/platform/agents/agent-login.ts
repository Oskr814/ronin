import { config } from '../config/config.js';
import { log } from '../logger.js';
import { IntegrationError } from '../integrations/contract/errors.js';
import { sendMail } from '../notify/notifier.js';
import { teamTo } from '../notify/notifications.js';
import { noticeOnce, quotaRecord, recordQuota } from '../quotas/quotas.js';
import { agentAccountText, agentQuotaKey } from './agent-names.js';

// An agent account that lost its login (#921): the agent answered that it
// isn't signed in (a token that expired or was revoked, no login at all).
// Whatever the agent, it's kept like a quota that ran out, under the same
// resource (`<kind>:<account>`), with `reason: 'login'`: nothing of the
// account starts until it's signed in again, waiting costs no attempt, and
// the dashboard says so on each work that waits. Nobody tells ronin the
// login is back, so it tries again every LOGIN_RETRY_MS; the run that works
// clears it (loginBack). Each agent knows how its own login is renewed: it
// says it in `hint`, which the dashboard and the email show.

export const LOGIN_RETRY_MS = 30 * 60_000;

// One email for each time it's lost, not one per retry: the notice lasts a
// week from when it was lost.
const NOTICE_MS = 7 * 24 * 60 * 60_000;

export interface LoginLost {
  resetAt: string;
  hint: string;
}

// Never throws: a login that can't be recorded must not hide why the run failed.
export async function recordLoginLost(kind: string, account: string, hint: string, now = new Date()): Promise<LoginLost> {
  const resource = agentQuotaKey(kind, account);
  const resetAt = new Date(now.getTime() + LOGIN_RETRY_MS).toISOString();

  try {
    // Lost since the first time, while no run worked in between: its retries
    // (past their reset) keep when it was lost, and its notice.
    const previous = await quotaRecord(resource);
    const lostAt = previous?.reason === 'login' && typeof previous.lostAt === 'string' ? previous.lostAt : now.toISOString();
    await recordQuota({
      resource,
      state: 'exhausted',
      source: `${kind}-login`,
      measuredAt: now.toISOString(),
      resetAt,
      resetEstimated: true,
      reason: 'login',
      hint,
      lostAt,
    });

    const until = new Date(Date.parse(lostAt) + NOTICE_MS).toISOString();
    if (await noticeOnce(`login:${resource}`, until, now)) await tell(agentAccountText(kind, account), hint);
  } catch (error) {
    log.error(`no se pudo anotar que ${agentAccountText(kind, account)} perdió su sesión`, error);
  }

  return { resetAt, hint };
}

// What an agent throws for a run that found its account without a login:
// runOn turns it into the wait the callers already know (AgentQuotaError).
export function loginLostError(kind: string, account: string, lost: LoginLost, cause?: unknown): IntegrationError {
  return new IntegrationError('unauthorized', `${agentAccountText(kind, account)} no tiene sesión. ${lost.hint}`, {
    resetAt: new Date(lost.resetAt),
    ...(cause ? { cause } : {}),
  });
}

// The same, for a call aside from any run (AgentTask.aside, #994): nothing
// is recorded and there's no wait, so runOn leaves it as it is.
export function asideLoginError(kind: string, account: string, cause?: unknown): IntegrationError {
  return new IntegrationError('unauthorized', `${agentAccountText(kind, account)} no tiene sesión para esta llamada`, cause ? { cause } : {});
}

// A run of the account that worked: its login is back. Never throws.
export async function loginBack(kind: string, account: string, now = new Date()): Promise<void> {
  const resource = agentQuotaKey(kind, account);
  try {
    const record = await quotaRecord(resource);
    if (record?.reason !== 'login') return;

    await recordQuota({ resource, state: 'available', source: `${kind}-login`, measuredAt: now.toISOString() });
    log.info(`${agentAccountText(kind, account)} volvió a tener sesión`);
  } catch (error) {
    log.error(`no se pudo anotar que ${agentAccountText(kind, account)} volvió a tener sesión`, error);
  }
}

// In the log always; by email to who gets the blocks, when there's email.
async function tell(who: string, hint: string): Promise<void> {
  const text = `${who} perdió su sesión: ronin no lanza sus agentes hasta que se vuelva a iniciar. ${hint}\n\nronin vuelve a probar cada ${LOGIN_RETRY_MS / 60_000} minutos, y sigue solo cuando la sesión vuelve.`;
  log.error(text);
  if (!config.gmailUser && !config.mailDir) return;

  // Outside a repo's run (teamTo throws there), NOTIFY_TO.
  const to = await Promise.resolve()
    .then(() => teamTo('bloqueo'))
    .catch(() => config.notifyTo);
  await sendMail({ to, subject: `[ronin] ${who} perdió su sesión`, text, team: true }).catch((error) =>
    log.error('no se pudo enviar el aviso de la sesión', error),
  );
}
