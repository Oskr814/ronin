import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { sendMail } from '@platform/notify/notifier.js';
import { listUsers, mailPrefs } from '@domains/access/accounts.js';
import type { PortalUser } from '@domains/access/types.js';
import { PORTAL_FROM_NAME, updateMail, updateUrl } from '../portal/mail.js';
import { listRequests, noteEvent } from '@domains/portal/requests.js';
import type { PortalRequest } from '@domains/portal/types.js';
import { claimNotice } from '../deploys/store.js';
import type { DeployRecord } from '@domains/deploys/types.js';
import { getUpdate, MAX_ATTEMPTS } from './store.js';
import type { UpdateEntry } from './types.js';

// Tells the people of the portal an update is live (#462): everyone with
// access to an app it touches, if they keep «Cuando sale una actualización»
// on — the same email for all. Waits a little for its entry in Novedades;
// past that, or if it couldn't be written, it goes with the requests it
// carried. Once per deploy (claimNotice). Inside withActiveRepo.

// How long a deployed update waits for its entry before it's announced
// without it: while it's being written (or not started), and while one that
// failed waits for its second try, which comes with a later tick.
export const WAIT_FOR_ENTRY_MS = 15 * 60_000;
export const WAIT_FOR_RETRY_MS = 2 * 60 * 60_000;

function waitsForEntry(entry: UpdateEntry | undefined, record: DeployRecord, now: number): boolean {
  const waited = now - Date.parse(record.endedAt ?? record.at);
  if (!entry || entry.state === 'writing') return waited < WAIT_FOR_ENTRY_MS;
  return entry.state === 'failed' && entry.attempts < MAX_ATTEMPTS && waited < WAIT_FOR_RETRY_MS;
}

// Who can see an app of the repo: their account works, and it's granted.
const canSee = (user: PortalUser, repo: string, app: string) =>
  !user.disabled && Boolean(user.passwordHash) && user.grants.some((g) => g.repo === repo && g.app === app);

export async function announceUpdate(record: DeployRecord, now = Date.now()): Promise<void> {
  if (record.state !== 'deployed' || record.prerelease || record.notifiedAt) return;
  const portal = activeRepo().portal;
  if (!portal) return;
  const entry = await getUpdate(record.repo, record.tag);
  if (waitsForEntry(entry, record, now)) return;
  const carried = (await listRequests()).filter((r) => r.repo === record.repo && r.deployed?.tag === record.tag);
  const ready = entry?.state === 'ready' ? entry : undefined;
  // What it brought, per app: its items, or the requests it carried.
  const apps = Object.keys(portal.apps).filter((app) => (ready ? ready.items.some((i) => i.app === app) : carried.some((r) => r.app === app)));
  if (!(await claimNotice(record))) return;
  if (!apps.length) {
    log.info(`novedades: ${record.tag} de ${record.repo} no trae nada que se note en el portal; nadie recibe correo`);
    return;
  }
  const url = updateUrl(config.portal.url, record.repo, record.tag);
  const told = new Map<string, { ok: boolean; muted: boolean; subject: string }>();
  // The whole update, as on its page: every app it touches.
  const update = {
    apps: apps.map((app) => portal.apps[app].name),
    title: ready ? (ready.title ?? ready.items[0].title) : `Actualización ${record.tag}`,
    ...(ready ? (ready.description ? { description: ready.description } : {}) : { requests: carried.map((r) => r.title) }),
  };
  for (const user of await listUsers()) {
    if (!apps.some((app) => canSee(user, record.repo, app))) continue;
    const mail = updateMail(user, update, url, config.portal.url);
    if (!mailPrefs(user).deployed) {
      told.set(user.id, { ok: true, muted: true, subject: mail.subject });
      continue;
    }
    const ok = await sendMail(mail, PORTAL_FROM_NAME).then(
      () => true,
      (error) => {
        log.error(`novedades: no se pudo avisar ${record.tag} a ${user.email}`, error);
        return false;
      },
    );
    told.set(user.id, { ok, muted: false, subject: mail.subject });
  }
  log.info(
    `novedades: ${record.tag} de ${record.repo} anunciada a ${[...told.values()].filter((t) => t.ok && !t.muted).length} persona(s)${ready ? '' : ', sin la novedad escrita'}`,
  );
  // In each request it carried, whether its person got the email.
  await noteCarried(carried, told);
}

async function noteCarried(carried: PortalRequest[], told: Map<string, { ok: boolean; muted: boolean; subject: string }>): Promise<void> {
  for (const request of carried) {
    const t = told.get(request.userId);
    if (!t) continue;
    await noteEvent(request.number, { kind: 'mail', to: 'person', subject: t.subject, ok: t.ok, ...(t.muted ? { muted: true } : {}) });
  }
}
