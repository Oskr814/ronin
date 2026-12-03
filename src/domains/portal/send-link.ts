import { log } from '@platform/logger.js';
import { sendMail } from '@platform/notify/notifier.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { issueLink } from '@domains/access/accounts.js';
import type { Send } from './types.js';
import type { LinkKind, PortalUser } from '@domains/access/types.js';
import { grantedApps } from './apps.js';
import { linkMail, linkUrl, PORTAL_FROM_NAME } from './mail.js';

// A new link to set the password, by email (#114). Says whether the email
// went out, and the link itself: the dashboard shows it to the admin when
// the email failed, so they can pass it on another way.
export async function sendPasswordLink(
  user: PortalUser,
  kind: LinkKind,
  opts: { portalUrl: string; entries: RepoEntry[]; send?: Send },
): Promise<{ sent: boolean; url: string }> {
  const { user: fresh, token } = await issueLink(user.id, kind);
  const url = linkUrl(opts.portalUrl, token);
  try {
    await (opts.send ?? sendMail)(linkMail(fresh, kind, url, opts.portalUrl, grantedApps(fresh.grants, opts.entries)), PORTAL_FROM_NAME);
    log.info(`portal: enlace de ${kind === 'invite' ? 'invitación' : 'contraseña'} enviado a ${fresh.email}`);
    return { sent: true, url };
  } catch (error) {
    log.error(`portal: no se pudo enviar el enlace a ${fresh.email}`, error);
    return { sent: false, url };
  }
}
