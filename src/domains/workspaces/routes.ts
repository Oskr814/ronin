import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { loadRepos } from '@platform/config/repos.js';
import { settingsPageView, connectionsView, linearTeams, readSettingsLog, saveNotifications, saveProfile, setTask, setValue, testMail } from './settings.js';
import {
  chooseGithubIssues,
  chooseLinearIssues,
  integrationsView,
  linearKey,
  linearRemove,
  linearTeam,
  removeCodeCredential,
  removeIssues,
  setCodeToken,
} from './integrations.js';
import { appCreated, appInstalled, appManifest, failedPath } from './github-app.js';
import {
  addRepoTo,
  addWorkspace,
  connectWorkspaceClaude,
  editWorkspace,
  removeRepoFrom,
  removeWorkspace,
  removeWorkspaceClaude,
  workspaceAgent,
  workspaceAgentSettings,
  workspacesView,
  workspaceRef,
  workspaceRefs,
} from './manage.js';
import { accountsView, removeAccountToken, setAccountPlan, setAccountToken } from './claude-accounts.js';
import { notifyChange } from '@platform/events/changes.js';
import { editRepo, reposView } from './repos.js';
import { saveSkillInstruction, skillsView } from './skills.js';
import { autonomyView, setAutonomyLevel } from './autonomy.js';
import { setRepoRole, setWorkspaceDefault, setWorkspaceRole, workspaceAccessView } from '../access/workspace-access.js';
import {
  addUser,
  giveUserAccount,
  removeUser,
  sendUserLink,
  takeUserAccount,
  updateTeamDefaults,
  updateTeamUser,
  usersView,
  userView,
} from '../access/users.js';
import { visibleRepos } from '../access/visible.js';
import { adminsOnly, anyObject, jsonBody, onError, onlyJson, repoParam } from '@platform/http/middleware.js';
import { connectGithub, disconnectGithub, myAccounts } from '@domains/access/my-accounts.js';
import type { DashboardEnv } from '@domains/access/types.js';

// Integraciones of a workspace (#501, workspaces): `?workspace=<slug>`, the default without it.
const inWorkspace = zValidator(
  'query',
  z.object({
    workspace: z
      .string()
      .regex(/^[a-z0-9-]{1,40}$/)
      .optional(),
  }),
  (result, c) => {
    if (!result.success) return c.json({ error: 'workspace inválido' }, 400);
  },
);

// Ajustes (#174) from the dashboard, in Hono (#235, stage 6) — server/
// apps/api/routes.ts mounts them under /api/settings. The profile and the
// notifications are everyone's own; the rest, admins only:
//   GET  /                        the person's profile, and for admins the settings (workspaces/settings.ts)
//   GET  /log                     every change made in Ajustes
//   GET  /integrations            issues, code, agents and notices, and what's missing (#501, workspaces/integrations.ts)
//   POST /integrations/issues/github   the issues on GitHub Issues
//   POST /integrations/issues/remove   no issues connection
//   POST /integrations/code/token      another token for the code connection
//   POST /integrations/code/remove     neither App nor token, to choose again (#610)
//   POST /integrations/code/app/manifest, GET …/created, GET …/installed: ronin's GitHub App (#610)
//   POST /integrations/linear/key      { key }: the workspace's Linear key, checked and sealed (workspaces/linear.ts)
//   POST /integrations/linear/remove   the workspace's Linear out (#713)
//   POST /integrations/linear/team     { connection, team }: the workspace's Linear team
//                                 (each of a workspace: ?workspace=<slug>, the default without it)
//   GET  /workspaces              the workspaces, their repos and agents (#501, workspaces/manage.ts)
//   POST /workspaces              { name, slug }: a new one
//   POST /workspaces/<slug>       { name }: renames it
//   POST /workspaces/<slug>/delete          deletes an empty one
//   POST /workspaces/<slug>/repos/add       { repo, path? }: a new repo of ronin's, cloned (#662), or one taken out, back
//   POST /workspaces/<slug>/repos/remove    { repo }: takes it out of ronin
//   POST /workspaces/<slug>/agents          { connection, on }: an agent in or out; { connection, default: true }: the one that runs its tasks
//   POST /workspaces/<slug>/claude          { token }: its Claude account, by its token (#713); …/claude/remove takes it out
//   POST /workspaces/<slug>/agent           { model?, effort? }: its runs' (#713), null for the general
//   GET  /workspaces/<slug>/skills          ronin's skills and the workspace's instructions for each, every version (#739); POST { skill, text } adds one
//   GET  /workspaces/<slug>/autonomy        how much review each scope of each app of its repos needs (#739); POST { repo, app, scope, level } sets one, { repo, app, scope, tacitHours } its tacit window
//   GET  /workspaces/<slug>/access          its Acceso (#713, access/workspace-access.ts); POST it, /repo and /default change it
//   GET  /connections             Instalación: the OAuth App, the webhooks, the signatures, the key
//   POST /connections/mail        a test mail to whoever asks
//   GET  /repos                   the repos of ronin (workspaces/repos.ts)
//   POST /repos/<owner>/<repo>    edits one
//   GET  /accounts                the Claude accounts and their plans (#234, workspaces/claude-accounts.ts)
//   POST /accounts/<account>      sets an account's plan
//   POST /accounts/<account>/token          sets the token its runs go on
//   POST /accounts/<account>/token/remove   takes it out
//   GET  /users[/<login>]         the team: its people, or one of them (access/users.ts)
//   POST /users                   adds someone
//   POST /users/<login>           changes what they can do
//   POST /users/<login>/remove    takes them off
//   POST /users/<login>/account[/link|/remove]  their account of ronin (#617)
//   POST /team                    the team's defaults
//   POST /profile                 the person's own profile
//   GET  /my-accounts, POST /my-accounts/github, POST …/github/remove: «Mis cuentas» (#617)
//   POST /notifications           which mails the person gets
//   POST /tasks                   a task type's model and effort
//   POST /values                  one setting's value
// Each body is checked by its service, which says what's wrong in words.

// A change only as JSON, which a plain HTML form can't send.

export function settingsRoutes() {
  const json = () => jsonBody(256 * 1024, 'el pedido no llegó bien');
  const repos = adminsOnly('solo los administradores cambian los repositorios');
  const accounts = adminsOnly('solo los administradores ven las cuentas de Claude');
  const users = adminsOnly('solo los administradores manejan los usuarios');
  const settings = adminsOnly('solo los administradores cambian los ajustes');
  const integrations = adminsOnly('solo los administradores ven las integraciones');
  const workspaces = adminsOnly('solo los administradores manejan los workspaces');
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      .get('/', async (c) => c.json(await settingsPageView(c.env.session.login, c.env.access.admin, await visibleRepos(c.env.access)), 200))
      .get('/log', adminsOnly('solo los administradores ven el registro'), async (c) => c.json({ registro: await readSettingsLog() }, 200))
      .get('/integrations', integrations, inWorkspace, async (c) => c.json(await integrationsView(c.req.valid('query').workspace), 200))
      .post('/integrations/issues/github', integrations, onlyJson, inWorkspace, async (c) =>
        c.json(await chooseGithubIssues(c.env.session.login, c.req.valid('query').workspace), 200),
      )
      .post('/integrations/issues/linear', integrations, onlyJson, inWorkspace, async (c) =>
        c.json(await chooseLinearIssues(c.env.session.login, c.req.valid('query').workspace), 200),
      )
      .post('/integrations/issues/remove', integrations, onlyJson, inWorkspace, async (c) =>
        c.json(await removeIssues(c.env.session.login, c.req.valid('query').workspace), 200),
      )
      .post('/integrations/linear/key', integrations, onlyJson, inWorkspace, json(), anyObject(), async (c) =>
        c.json(await linearKey(c.env.session.login, c.req.valid('json'), c.req.valid('query').workspace), 200),
      )
      .post('/integrations/linear/remove', integrations, onlyJson, inWorkspace, async (c) =>
        c.json(await linearRemove(c.env.session.login, c.req.valid('query').workspace), 200),
      )
      .post('/integrations/linear/team', integrations, onlyJson, inWorkspace, json(), anyObject(), async (c) =>
        c.json(await linearTeam(c.env.session.login, c.req.valid('json'), c.req.valid('query').workspace), 200),
      )
      .post('/integrations/code/token', integrations, onlyJson, inWorkspace, json(), anyObject(), async (c) =>
        c.json(await setCodeToken(c.env.session.login, c.req.valid('json'), c.req.valid('query').workspace), 200),
      )
      .post('/integrations/code/remove', integrations, onlyJson, inWorkspace, async (c) =>
        c.json(await removeCodeCredential(c.env.session.login, c.req.valid('query').workspace), 200),
      )
      // ronin's GitHub App, made and installed from here (#610): the form for
      // GitHub, and GitHub's two ways back, which end on the integration's page.
      .post('/integrations/code/app/manifest', integrations, onlyJson, inWorkspace, json(), anyObject(), async (c) =>
        c.json(await appManifest(c.env.session.login, c.req.valid('json'), c.req.valid('query').workspace ?? null), 200),
      )
      .get('/integrations/code/app/created', integrations, async (c) =>
        c.redirect(await appCreated(c.env.session.login, c.req.query()).catch((error: unknown) => failedPath(null, error)), 302),
      )
      .get('/integrations/code/app/installed', integrations, async (c) =>
        c.redirect(await appInstalled(c.env.session.login, c.req.query()).catch((error: unknown) => failedPath(null, error)), 302),
      )
      .get('/workspaces', workspaces, async (c) => c.json(await workspacesView(), 200))
      .post('/workspaces', workspaces, onlyJson, json(), anyObject(), async (c) => c.json(await addWorkspace(c.env.session.login, c.req.valid('json')), 200))
      .post('/workspaces/:slug/delete', workspaces, onlyJson, async (c) => c.json(await removeWorkspace(c.env.session.login, c.req.param('slug') ?? ''), 200))
      .post('/workspaces/:slug/repos/add', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await addRepoTo(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      .post('/workspaces/:slug/repos/remove', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await removeRepoFrom(c.env.session.login, c.req.valid('json')), 200),
      )
      .get('/workspaces/:slug/access', users, async (c) =>
        c.json(await workspaceAccessView(await workspaceRef(c.req.param('slug') ?? ''), await loadRepos()), 200),
      )
      .post('/workspaces/:slug/access', users, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setWorkspaceRole(c.env.session.login, await workspaceRef(c.req.param('slug') ?? ''), c.req.valid('json'), await loadRepos()), 200),
      )
      .post('/workspaces/:slug/access/repo', users, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setRepoRole(c.env.session.login, await workspaceRef(c.req.param('slug') ?? ''), c.req.valid('json'), await loadRepos()), 200),
      )
      .post('/workspaces/:slug/access/default', users, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setWorkspaceDefault(c.env.session.login, await workspaceRef(c.req.param('slug') ?? ''), c.req.valid('json'), await loadRepos()), 200),
      )
      .post('/workspaces/:slug/claude', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await connectWorkspaceClaude(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      .post('/workspaces/:slug/claude/remove', workspaces, onlyJson, async (c) =>
        c.json(await removeWorkspaceClaude(c.env.session.login, c.req.param('slug') ?? ''), 200),
      )
      // A workspace's instructions for ronin's skills (#739).
      .get('/workspaces/:slug/skills', workspaces, async (c) => c.json(await skillsView(c.req.param('slug') ?? ''), 200))
      .post('/workspaces/:slug/skills', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await saveSkillInstruction(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      // How much review each scope of its apps needs (#739).
      .get('/workspaces/:slug/autonomy', workspaces, async (c) => c.json(await autonomyView(c.req.param('slug') ?? ''), 200))
      .post('/workspaces/:slug/autonomy', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setAutonomyLevel(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      .post('/workspaces/:slug/agent', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await workspaceAgentSettings(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      .post('/workspaces/:slug/agents', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await workspaceAgent(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      .post('/workspaces/:slug', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await editWorkspace(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      .get('/connections', adminsOnly('solo los administradores ven las conexiones'), async (c) => c.json(await connectionsView(), 200))
      .post('/connections/mail', adminsOnly('solo los administradores ven las conexiones'), async (c) => c.json(await testMail(c.env.session.login), 200))

      .get('/repos', repos, async (c) => c.json(await reposView(await loadRepos()), 200))
      .post('/repos/:owner/:name', repos, onlyJson, json(), anyObject(), async (c) => {
        const repo = repoParam(c);
        const out = await editRepo(c.env.session.login, repo, c.req.valid('json'), await loadRepos());
        notifyChange({ type: 'github', repo, forget: true });
        return c.json(out, 200);
      })

      .get('/accounts', accounts, async (c) => c.json(await accountsView(await loadRepos()), 200))
      .post('/accounts/:account', accounts, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setAccountPlan(c.env.session.login, c.req.param('account'), c.req.valid('json'), await loadRepos()), 200),
      )
      .post('/accounts/:account/token', accounts, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setAccountToken(c.env.session.login, c.req.param('account'), c.req.valid('json'), await loadRepos()), 200),
      )
      .post('/accounts/:account/token/remove', accounts, onlyJson, async (c) =>
        c.json(await removeAccountToken(c.env.session.login, c.req.param('account'), await loadRepos()), 200),
      )

      .get('/users', users, async (c) => c.json(await usersView(await workspaceRefs()), 200))
      .get('/users/:login', users, async (c) => {
        const view = await userView(c.req.param('login') ?? '', await loadRepos(), await workspaceRefs());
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
        c.json(await updateTeamUser(c.env.session.login, c.req.param('login'), c.req.valid('json'), await loadRepos(), await workspaceRefs()), 200),
      )
      .post('/team', users, onlyJson, json(), anyObject(), async (c) => c.json(await updateTeamDefaults(c.env.session.login, c.req.valid('json')), 200))

      // «Mis cuentas» (#617): the person's own accounts, to act as them.
      .get('/my-accounts', async (c) => c.json({ cuentas: await myAccounts(c.env.session.login) }, 200))
      .post('/my-accounts/github', onlyJson, json(), anyObject(), async (c) =>
        c.json({ cuentas: await connectGithub(c.env.session.login, c.req.valid('json')) }, 200),
      )
      .post('/my-accounts/github/remove', onlyJson, async (c) => c.json({ cuentas: await disconnectGithub(c.env.session.login) }, 200))
      .post('/profile', onlyJson, json(), anyObject(), async (c) =>
        c.json(await saveProfile(c.env.session.login, c.req.valid('json'), await linearTeams(await visibleRepos(c.env.access))), 200),
      )
      .post('/notifications', onlyJson, json(), anyObject(), async (c) =>
        c.json(await saveNotifications(c.env.session.login, c.req.valid('json'), await visibleRepos(c.env.access)), 200),
      )
      .post('/tasks', onlyJson, json(), anyObject(), settings, async (c) => c.json(await setTask(c.env.session.login, c.req.valid('json')), 200))
      .post('/values', onlyJson, json(), anyObject(), settings, async (c) => c.json(await setValue(c.env.session.login, c.req.valid('json')), 200))
  );
}
