import { readFile } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { loadRepos } from '@platform/config/repos.js';
import { log } from '@platform/logger.js';
import { recipientsFor, teamTo } from '@platform/notify/notifications.js';
import { sendMail, type Mail } from '@platform/notify/notifier.js';
import { getUser, mailPrefs } from '@domains/access/accounts.js';
import type { PersonMail } from './types.js';
import type { PortalUser } from '@domains/access/types.js';
import { bigRequestMail, decideMail, followedMail, PORTAL_FROM_NAME, teamRequestMail } from './mail.js';
import { activePriority, noteEvent, patchOf, prototypePatchPath, requestDir, type PortalRequest } from './requests.js';

const isPersonMail = (m: Mail): m is PersonMail => 'topic' in m;

// Whether the person keeps that group of emails on (#461). An account that
// can't be read gets the defaults.
async function wanted(userId: string, mail: Mail): Promise<boolean> {
  if (!isPersonMail(mail)) return true;
  const user = await getUser(userId).catch(() => undefined);
  return mailPrefs(user ?? {})[mail.topic];
}

// Sends a request's emails and logs the ones that fail: a lost email never
// holds a request back. Each one, sent or not, goes to the request's
// activity (#132); one the person turned off, as not sent (#461).
export async function sendPortalMails(request: PortalRequest, mails: Array<Mail | undefined>): Promise<void> {
  const sent: Mail[] = [];
  for (const mail of mails) {
    if (!mail) continue;
    if (await wanted(request.userId, mail)) sent.push(mail);
    else await noteEvent(request.number, { kind: 'mail', to: 'person', subject: mail.subject, ok: true, muted: true });
  }
  const results = await Promise.allSettled(sent.map((m) => sendMail(m, PORTAL_FROM_NAME)));
  for (const [i, result] of results.entries()) {
    if (result.status === 'rejected') log.error(`portal: no se pudo enviar un correo del pedido P-${request.number}`, result.reason);
    await noteEvent(request.number, { kind: 'mail', to: sent[i].team ? 'team' : 'person', subject: sent[i].subject, ok: result.status === 'fulfilled' });
  }
}

// To the dev team, with its issue and the last prototype's diff (or a
// reported error's reproduction's) when there is one.
export async function teamMail(request: PortalRequest, user: PortalUser | undefined): Promise<Mail> {
  const file = patchOf(request);
  const patch = file ? await readFile(prototypePatchPath(request.number, file), 'utf8').catch(() => undefined) : undefined;
  return { ...teamRequestMail(request, user, await teamTo('pedido-equipo'), requestDir(request.number), patch), team: true };
}

// A request the team takes now: the person hears right away; the team, with
// the link, once its issue is open (issue.ts).
export async function handOverMail(request: PortalRequest, user: PortalUser | undefined): Promise<void> {
  if (user) await sendPortalMails(request, [bigRequestMail(request, user, config.portal.url)]);
}

// A request that waits for a dev's decision (#353): the team hears it as it
// hears of a PR waiting for an approval. Outside withActiveRepo too (the
// person approving the prototype, on the portal): its repo by its name.
export async function awaitingDevMail(request: PortalRequest, user: PortalUser | undefined): Promise<void> {
  // Without repos.json, the team's own choices (or NOTIFY_TO) still get it.
  const entry = (await loadRepos().catch(() => [])).find((e) => e.productRepo === request.repo);
  // A prioritario: also to whoever chose those, without the others (#430).
  const lists = await Promise.all(
    (activePriority(request) ? (['pedido-revisar', 'pedido-prioritario'] as const) : (['pedido-revisar'] as const)).map((event) =>
      recipientsFor(request.repo, entry, event),
    ),
  );
  const to = [...new Set(lists.flatMap((list) => list.split(',').map((a) => a.trim())).filter(Boolean))].join(', ');
  await sendPortalMails(request, [{ ...decideMail(request, user, to, config.dashboard.url), team: true }]);
}

// It reached the application: whoever else asked to hear it (#1467). They
// chose it on that request, so the groups they turned off don't hold it.
export async function tellFollowers(request: PortalRequest): Promise<void> {
  for (const id of request.followers ?? []) {
    try {
      const user = await getUser(id);
      if (user) await sendMail(followedMail(request, user, config.portal.url), PORTAL_FROM_NAME);
    } catch (error) {
      log.error(`portal: no se pudo avisar que P-${request.number} está en la aplicación`, error);
    }
  }
}
