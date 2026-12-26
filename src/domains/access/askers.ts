import { config } from '@platform/config/config.js';
import type { PortalUser } from './types.js';

// The role Pedidos (#1467), experimental: an account that enters the
// dashboard only to ask, without being of the team. It has no login: its
// session is of the account, under a name no login can have (isLogin asks
// for a letter or a number first), so nothing that looks for a member of the
// team finds one.

const PREFIX = '~';

export const askerSession = (id: string) => `${PREFIX}${id.toLowerCase()}`;
export const isAskerSession = (login: string) => login.startsWith(PREFIX);

// Whether the account enters the dashboard to ask, now: with the setting
// off, nobody does. With a login, it's someone of the team's.
export const entersToAsk = (user: PortalUser): boolean => config.requestsInDashboard && !user.login && !user.disabled && user.asksInDashboard === true;
