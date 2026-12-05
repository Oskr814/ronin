import type { Mail } from '@platform/notify/notifier.js';
import { esc, portalMailHtml } from '@platform/notify/portal-mail.js';
import type { PortalUser } from '@domains/access/types.js';

export const updateUrl = (portalUrl: string, repo: string, tag: string) => `${portalUrl}/novedades/${repo}/${encodeURIComponent(tag)}`;

// An update that's live (#462), to everyone with access to an app it
// touches: the same email for all, in the old changelog's words — its
// headline and description, or, while it has none, the requests it carried
// — and the link to the update in Novedades, which marks what each one
// asked for.
export function updateMail(
  user: PortalUser,
  update: { apps: string[]; title: string; description?: string; requests?: string[] },
  url: string,
  portalUrl: string,
): Mail & { topic: 'deployed' } {
  const first = user.name.split(/\s+/)[0] || user.name;
  const intro = [`Hola ${first},`, `Ya está en la aplicación una actualización de ${update.apps.join(', ')}:`];
  const body = update.description ?? (update.requests?.length ? `Trae: ${update.requests.map((t) => `"${t}"`).join(', ')}.` : '');
  const outro = 'Si no ves los cambios, recarga la página.';

  return {
    topic: 'deployed',
    to: user.email,
    // Without the written update its title is only the tag: the apps say more.
    subject: update.requests ? `Nueva actualización de ${update.apps.join(', ')}` : `Nueva actualización: ${update.title}`,
    text: `${intro.join('\n\n')}\n\n${update.title}${body ? `\n${body}` : ''}\n\nLo que trae, en Novedades: ${url}\n\n${outro}`,
    html: portalMailHtml(
      [...intro.map(esc), `<b style="font-size:16px">${esc(update.title)}</b>${body ? `<br><span style="color:#434A5E">${esc(body)}</span>` : ''}`, esc(outro)],
      { label: 'Ver la actualización', url },
      portalUrl,
    ),
  };
}
