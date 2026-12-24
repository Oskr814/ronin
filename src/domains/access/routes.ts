import { Hono } from 'hono';
import { loadRepos } from '@platform/config/repos.js';
import { adminsOnly, anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv, WorkspaceRef } from './types.js';
import { visibleRepos } from './visible.js';
import { connectGithub, disconnectGithub, myAccounts } from './my-accounts.js';
import { saveNotifications, saveProfile, type Tracker, type TrackerChoice } from './profile.js';
import { addUser, giveUserAccount, removeUser, sendUserLink, takeUserAccount, updateTeamUser, usersView, userView } from './users.js';
import { setRepoRole, setWorkspaceDefault, setWorkspaceRole, workspaceAccessView } from './workspace-access.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';

// Who is who and what they can do, under /api/settings next to the rest of
// Ajustes (#834). Everyone's own:
//   POST /profile                 Mi perfil (access/profile.ts)
//   POST /notifications           which mails the person gets
//   GET  /my-accounts, POST /my-accounts/github, POST …/github/remove: «Mis cuentas» (#617)
// Admins only:
//   GET  /users[/<login>]         the team: its people, or one of them (access/users.ts)
//   POST /users                   adds someone
//   POST /users/<login>           changes what they can do
//   POST /users/<login>/remove    takes them off
//   POST /users/<login>/account[/link|/remove]  their account of ronin (#617)
//   GET  /workspaces/<slug>/access          a workspace's Acceso (#713, access/workspace-access.ts); POST it, /repo and /default change it
// Each body is checked by its service, which says what's wrong in words.

// What these routes read from the workspaces (workspaces/manage.ts and
// workspaces/settings.ts), which depend on access: given, so access doesn't
// depend on them.
export interface AccessRoutesDeps {
  workspaceRefs: () => Promise<WorkspaceRef[]>;
  workspaceRef: (slug: string) => Promise<WorkspaceRef>;
  trackerPeople: Record<Tracker, (entries: RepoEntry[]) => Promise<TrackerChoice[]>>;
  // Their works that waited to know who they are in that workspace's tracker (#1371).
  assignWaiting: (login: string, tracker: Tracker, workspace: string) => Promise<unknown>;
}

export function accessRoutes(deps: AccessRoutesDeps) {
  const json = () => jsonBody(256 * 1024, 'el pedido no llegó bien');
  const users = adminsOnly('solo los administradores manejan los usuarios');
  const workspace = (slug: string | undefined) => deps.workspaceRef(slug ?? '');

  // Each tracker's people are read only when they say who they are in it.
  const profileSaved = async (login: string, body: Record<string, unknown>, entries: RepoEntry[]) => {
    const people = async (tracker: Tracker) => (body[tracker] === undefined ? [] : deps.trackerPeople[tracker](entries));
    const [linear, jira] = await Promise.all([people('linear'), people('jira')]);

    return saveProfile(login, body, { linear, jira }, (tracker, workspace) => deps.assignWaiting(login, tracker, workspace));
  };

  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      .post('/profile', onlyJson, json(), anyObject(), async (c) =>
        c.json(await profileSaved(c.env.session.login, c.req.valid('json'), await visibleRepos(c.env.access)), 200),
      )
      .post('/notifications', onlyJson, json(), anyObject(), async (c) =>
        c.json(await saveNotifications(c.env.session.login, c.req.valid('json'), await visibleRepos(c.env.access)), 200),
      )
      // «Mis cuentas» (#617): the person's own accounts, to act as them.
      .get('/my-accounts', async (c) => c.json({ cuentas: await myAccounts(c.env.session.login) }, 200))
      .post('/my-accounts/github', onlyJson, json(), anyObject(), async (c) =>
        c.json({ cuentas: await connectGithub(c.env.session.login, c.req.valid('json')) }, 200),
      )
      .post('/my-accounts/github/remove', onlyJson, async (c) => c.json({ cuentas: await disconnectGithub(c.env.session.login) }, 200))

      .get('/users', users, async (c) => c.json(await usersView(await deps.workspaceRefs()), 200))
      .get('/users/:login', users, async (c) => {
        const view = await userView(c.req.param('login') ?? '', await loadRepos(), await deps.workspaceRefs());

        return view ? c.json(view, 200) : c.json({ error: 'esa persona no está en la lista' }, 404);
      })
      .post('/users', users, onlyJson, json(), anyObject(), async (c) => c.json(await addUser(c.env.session.login, c.req.valid('json')), 200))
      .post('/users/:login/remove', users, onlyJson, async (c) => c.json(await removeUser(c.env.session.login, c.req.param('login') ?? ''), 200))
      .post('/users/:login/account', users, onlyJson, json(), anyObject(), async (c) =>
        c.json(await giveUserAccount(c.env.session.login, c.req.param('login') ?? '', c.req.valid('json')), 200),
      )
      .post('/users/:login/account/link', users, onlyJson, async (c) => c.json(await sendUserLink(c.env.session.login, c.req.param('login') ?? ''), 200))
      .post('/users/:login/account/remove', users, onlyJson, async (c) => c.json(await takeUserAccount(c.env.session.login, c.req.param('login') ?? ''), 200))
      .post('/users/:login', users, onlyJson, json(), anyObject(), async (c) =>
        c.json(await updateTeamUser(c.env.session.login, c.req.param('login'), c.req.valid('json'), await loadRepos(), await deps.workspaceRefs()), 200),
      )

      .get('/workspaces/:slug/access', users, async (c) => c.json(await workspaceAccessView(await workspace(c.req.param('slug')), await loadRepos()), 200))
      .post('/workspaces/:slug/access', users, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setWorkspaceRole(c.env.session.login, await workspace(c.req.param('slug')), c.req.valid('json'), await loadRepos()), 200),
      )
      .post('/workspaces/:slug/access/repo', users, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setRepoRole(c.env.session.login, await workspace(c.req.param('slug')), c.req.valid('json'), await loadRepos()), 200),
      )
      .post('/workspaces/:slug/access/default', users, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setWorkspaceDefault(c.env.session.login, await workspace(c.req.param('slug')), c.req.valid('json'), await loadRepos()), 200),
      )
  );
}
