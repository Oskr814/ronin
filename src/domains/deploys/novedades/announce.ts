import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { sendMail } from '@platform/notify/notifier.js';
import { listUsers, mailPrefs } from '@domains/access/accounts.js';
import type { PortalUser } from '@domains/access/types.js';
import { getDb } from '@platform/db/db.js';
import { PORTAL_FROM_NAME } from '@platform/notify/portal-mail.js';
import { requestsInRelease } from '@domains/model/releases.js';
import { listRequestRecords } from '@domains/model/requests/read.js';
import { updateMail, updateUrl } from './mail.js';
import { claimNotice } from '../store.js';
import type { DeployRecord } from '@domains/deploys/types.js';
import { getUpdate, MAX_ATTEMPTS } from './store.js';
import type { UpdateEntry } from './types.js';

// Tells the people of the portal an update is live (#462): everyone with
// access to an app it touches, if they keep «Cuando sale una actualización»
// on — the same email for all. Waits a little for its entry in Novedades;
// past that, or if it couldn't be written, it goes with the requests it
// carried, as the model has them (#838). Once per deploy (claimNotice).
// Inside withActiveRepo.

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
  const numbers = new Set(await requestsInRelease(getDb(), record.repo, record.tag));
  const carried = (await listRequestRecords([record.repo])).filter((r) => numbers.has(r.number));
  const ready = entry?.state === 'ready' ? entry : undefined;
  // What it brought, per app: its items, or the requests it carried.
  const apps = Object.keys(portal.apps).filter((app) => (ready ? ready.items.some((i) => i.app === app) : carried.some((r) => r.app === app)));
  if (!(await claimNotice(record))) return;
  if (!apps.length) {
    log.info(`novedades: ${record.tag} de ${record.repo} no trae nada que se note en el portal; nadie recibe correo`);
    return;
  }
  const url = updateUrl(config.portal.url, record.repo, record.tag);
  let sent = 0;
  // The whole update, as on its page: every app it touches.
  const update = {
    apps: apps.map((app) => portal.apps[app].name),
    title: ready ? (ready.title ?? ready.items[0].title) : `Actualización ${record.tag}`,
    ...(ready ? (ready.description ? { description: ready.description } : {}) : { requests: carried.map((r) => r.title) }),
  };
  for (const user of await listUsers()) {
    if (!apps.some((app) => canSee(user, record.repo, app)) || !mailPrefs(user).deployed) continue;

    const ok = await sendMail(updateMail(user, update, url, config.portal.url), PORTAL_FROM_NAME).then(
      () => true,
      (error) => {
        log.error(`novedades: no se pudo avisar ${record.tag} a ${user.email}`, error);
        return false;
      },
    );
    if (ok) sent++;
  }

  log.info(`novedades: ${record.tag} de ${record.repo} anunciada a ${sent} persona(s)${ready ? '' : ', sin la novedad escrita'}`);
}
