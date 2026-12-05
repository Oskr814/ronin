// `pnpm accounts` (#617): the dashboard's accounts from the terminal, for
// the first admin — nobody can give them one from Ajustes yet — or whoever
// can't get in anymore. In the image, `node dist/apps/cli/accounts.js …`.
//
//   pnpm accounts                                 who enters the dashboard, with which email
//   pnpm accounts invite <login> <email> [--admin] [--name "…"]
//                                                 gives them an account (the one with that email,
//                                                 if there's one) and the link to set its password
//   pnpm accounts link <login>                    a new link: to set the password, or change it
//
// The link goes by email when there's mail (GMAIL_USER), and is printed
// either way: it's the only way in until the password is set.
import { parseArgs } from 'node:util';
import { closeDb } from '@platform/db/db.js';
import { config } from '@platform/config/config.js';
import { accountsByLogin, giveAccount, resendAccountLink } from '@domains/access/dashboard-accounts.js';
import { loadTeam, readTeam } from '@domains/access/team.js';
import { withMember } from '@domains/access/team-store.js';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    admin: { type: 'boolean' },
    name: { type: 'string' },
  },
});
const by = process.env.USER ?? 'terminal';
const [command, login, email] = positionals;

const said = (r: { sent: boolean; url?: string }) =>
  r.url
    ? `${r.sent ? 'Le llegó por correo el enlace' : 'No salió el correo: pásale el enlace'} (vale 24 horas, una sola vez):\n${r.url}`
    : 'Ya tiene contraseña.';

try {
  if (!config.dashboard.url) throw new Error('falta DASHBOARD_URL en .env: el enlace abre el tablero');
  if (!command) {
    const team = await readTeam();
    const accounts = await accountsByLogin();
    for (const who of [...new Set([...Object.keys(team.people), ...accounts.keys()])].sort()) {
      const account = accounts.get(who);
      const state = !account
        ? 'sin cuenta'
        : account.disabled
          ? 'desactivada'
          : account.passwordHash
            ? account.email
            : `${account.email} (sin contraseña todavía)`;
      console.log(`${who}${team.people[who]?.role === 'admin' ? ' (admin)' : ''}: ${state}`);
    }
  } else if (command === 'invite') {
    if (!login || !email) throw new Error('uso: pnpm accounts invite <usuario> <correo> [--admin] [--name "…"]');
    const given = await giveAccount(by, login, { email, name: values.name });
    if (values.admin)
      await withMember(
        login.toLowerCase(),
        (member) => {
          member.role = 'admin';
        },
        { create: true },
      );
    await loadTeam();
    console.log(`${login.toLowerCase()} entra al tablero con ${given.account.email}${values.admin ? ', como administrador' : ''}. ${said(given)}`);
  } else if (command === 'link') {
    if (!login) throw new Error('uso: pnpm accounts link <usuario>');
    console.log(said(await resendAccountLink(login.toLowerCase())));
  } else throw new Error(`no conozco «${command}»: invite, link o nada`);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await closeDb();
}
