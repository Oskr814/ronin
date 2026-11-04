import { config } from '@platform/config/config.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import type { ClaudeUsageLimitError } from '@platform/claude/claude-runner.js';
import { log } from '@platform/logger.js';
import { resumeText } from '@platform/quotas/gate.js';
import { noticeOnce } from '@platform/quotas/quotas.js';
import { UNKNOWN_LIMIT_RETRY_MS } from '@platform/claude/claude-usage.js';
import { getUser } from './accounts.js';
import { replyMail } from './mail.js';
import { sendPortalMails } from './notify.js';
import { addRoninMessage, updateUnlessClosed } from './requests.js';

// A request ronin can't work on now because its Claude account is out of
// quota (#508): it stays where it was ('thinking', 'minor', 'reproducing')
// and its worker comes back once the quota does (the tick's sweep waits for
// it). The person hears when, once per wait, and doesn't have to write again.

export function quotaReply(error: Pick<ClaudeUsageLimitError, 'resetAt'>, now = new Date()): string {
  return `Ahora mismo no tengo capacidad para seguir con tu pedido. Lo retomo ${resumeText(error.resetAt, now)}, sin que tengas que hacer nada: te escribo por aquí en cuanto avance.`;
}

export async function waitForQuota(n: number, error: ClaudeUsageLimitError, now = new Date()): Promise<void> {
  const until = error.resetAt ?? new Date(now.getTime() + UNKNOWN_LIMIT_RETRY_MS).toISOString();
  const tell = await noticeOnce(`portal:${activeRepo().productRepo}:P-${n}`, until, now);
  log.info(`portal: el pedido P-${n} espera cuota de Claude hasta ${until}`);
  const updated = await updateUnlessClosed(n, (r) => {
    if (tell) addRoninMessage(r, quotaReply(error, now));
    delete r.worker;
  });
  if (!updated || !tell) return;

  const user = await getUser(updated.userId);
  if (user) await sendPortalMails(updated, [replyMail(updated, user, config.portal.url)]);
}
