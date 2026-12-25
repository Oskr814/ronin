import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { loadRepos } from '@platform/config/repos.js';
import { settingsPageView, connectionsView, readSettingsLog, setValue, testMail } from './settings.js';
import {
  chooseGithubIssues,
  chooseLinearIssues,
  integrationsView,
  linearKey,
  linearRemove,
  linearTeam,
  jiraKey,
  jiraProject,
  jiraType,
  trackerStatesRead,
  trackerStatesSave,
  jiraRemove,
  chooseJiraIssues,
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
  workspacesView,
} from './manage.js';
import { checkWorkspaceGateway, connectWorkspaceGateway, editWorkspaceGateway, removeWorkspaceGateway, workspaceGatewayState } from './gateways.js';
import {
  cancelWorkspaceCodexLogin,
  codexAccountsView,
  codexLoginState,
  measureCodexAccount,
  removeWorkspaceCodex,
  startWorkspaceCodexLogin,
  useWorkspaceCodex,
} from './codex-accounts.js';
import { accountsView, probeAccountQuota, removeAccountToken, setAccountToken } from './claude-accounts.js';
import { chooseGatewayModels } from './gateway-models.js';
import { agentModelsView, askAgentModels } from './agent-models.js';
import { modelsPageView, setAgentLevel, setTaskLevel, setWorkspaceLevel } from './model-levels.js';
import { notifyChange } from '@platform/events/changes.js';
import { editRepo, reposView } from './repos.js';
import { reachableRepos, repoBranchesView } from './repo-branch.js';
import { saveSkillInstruction, skillsView } from './skills.js';
import { visibleRepos } from '../access/visible.js';
import { adminsOnly, anyObject, jsonBody, onError, onlyJson, repoParam } from '@platform/http/middleware.js';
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
// apps/api/routes.ts mounts them under /api/settings. The page itself is
// everyone's; the rest, admins only:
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
//   POST /integrations/issues/jira     "Usar JIRA": the workspace's issues on its JIRA project
//   POST /integrations/jira/key        { site, email, token }: the workspace's JIRA, checked and sealed (workspaces/jira.ts)
//   POST /integrations/jira/remove     the workspace's JIRA out
//   POST /integrations/jira/project    { connection, project }: the workspace's JIRA project
//   POST /integrations/jira/type       { connection, type }: the issue type ronin creates with (jira-settings.ts)
//   POST /integrations/{jira,linear}/states        { connection, states }: ronin's states mapped to the tracker's (tracker-states.ts)
//   POST /integrations/{jira,linear}/states/read   { connection }: the tracker's statuses, read again
//                                 (each of a workspace: ?workspace=<slug>, the default without it)
//   GET  /workspaces              the workspaces, their repos and agents (#501, workspaces/manage.ts)
//   POST /workspaces              { name, slug }: a new one
//   POST /workspaces/<slug>       { name }: renames it
//   POST /workspaces/<slug>/delete          deletes an empty one
//   POST /workspaces/<slug>/repos/add       { repo, path?, branch? }: a new repo of ronin's, cloned (#662), or one taken out, back
//   GET  /workspaces/<slug>/repos/reachable the repositories its credential reaches, to add one (#1438)
//   GET  /workspaces/<slug>/repos/branches  the branch each of its repos works from, and its main one (#1437, workspaces/repo-branch.ts)
//   POST /workspaces/<slug>/repos/remove    { repo }: takes it out of ronin
//   POST /workspaces/<slug>/agents          { connection, on }: an agent in or out; { connection, default: true }: the one that runs its tasks
//   POST /workspaces/<slug>/claude          { token }: its Claude account, by its token (#713); …/claude/remove takes it out
//   POST /workspaces/<slug>/gateways        { name, url, key }: its Claude through a gateway, checked (#1302, workspaces/gateways.ts)
//   GET  /workspaces/<slug>/gateways/<id>   how it is now: its models, its budget, whether it answers
//   POST /workspaces/<slug>/gateways/<id>/models  { models }: which of its models are used (#1353, workspaces/gateway-models.ts)
//   POST /workspaces/<slug>/gateways/<id>   { name?, url?, key? }: edits it; …/check tries it again, …/remove takes it out
//   POST /workspaces/<slug>/codex/login     { account }: `codex login --device-auth` for its Codex (#1019, workspaces/codex-accounts.ts)
//   POST /workspaces/<slug>/codex           { account }: a Codex account already signed in; …/codex/remove takes it out
//   GET  /codex                   the installation's Codex accounts; GET|POST /codex/<account>/login[/cancel], POST /codex/<account>/quota
//   GET|POST /workspaces/<slug>/models      its Agente y modelos (#1137): its level; POST …/models/task an exception (workspaces/model-levels.ts)
//   GET  /workspaces/<slug>/skills          ronin's skills and the workspace's instructions for each, every version (#739); POST { skill, text } adds one
//   GET|POST /workspaces/<slug>/autonomy  its Autonomía (#739): develop/autonomy/routes.ts, mounted next to these
//   GET  /workspaces/<slug>/access          its Acceso: access/routes.ts, mounted next to these
//   GET  /connections             Instalación: the webhooks, the signatures, the key, the mail
//   POST /connections/mail        a test mail to whoever asks
//   GET  /repos                   the repos of ronin (workspaces/repos.ts)
//   POST /repos/<owner>/<repo>    edits one
//   GET  /accounts                the Claude accounts and their plans (#234, workspaces/claude-accounts.ts)
//   POST /accounts/<account>      sets an account's plan
//   POST /accounts/<account>/token          sets the token its runs go on
//   POST /accounts/<account>/token/remove   takes it out
//   GET  /models                  the models of each agent account (#1019, workspaces/agent-models.ts)
//   POST /models/<integration>/<account>    asks an account's models again
//   POST /models/<integration>/<account>/levels  { level, model, effort? }: a level of the account (#1137)
//   Usuarios, Mi perfil, the person's emails and «Mis cuentas»: access/routes.ts, mounted next to these
//   POST /values                  one setting's value
// Each body is checked by its service, which says what's wrong in words.

// A change only as JSON, which a plain HTML form can't send.

export function settingsRoutes() {
  const json = () => jsonBody(256 * 1024, 'el pedido no llegó bien');
  const repos = adminsOnly('solo los administradores cambian los repositorios');
  const accounts = adminsOnly('solo los administradores ven las cuentas de Claude');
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
      .post('/integrations/issues/jira', integrations, onlyJson, inWorkspace, async (c) =>
        c.json(await chooseJiraIssues(c.env.session.login, c.req.valid('query').workspace), 200),
      )
      .post('/integrations/jira/key', integrations, onlyJson, inWorkspace, json(), anyObject(), async (c) =>
        c.json(await jiraKey(c.env.session.login, c.req.valid('json'), c.req.valid('query').workspace), 200),
      )
      .post('/integrations/jira/remove', integrations, onlyJson, inWorkspace, async (c) =>
        c.json(await jiraRemove(c.env.session.login, c.req.valid('query').workspace), 200),
      )
      .post('/integrations/jira/project', integrations, onlyJson, inWorkspace, json(), anyObject(), async (c) =>
        c.json(await jiraProject(c.env.session.login, c.req.valid('json'), c.req.valid('query').workspace), 200),
      )
      .post('/integrations/jira/type', integrations, onlyJson, inWorkspace, json(), anyObject(), async (c) =>
        c.json(await jiraType(c.env.session.login, c.req.valid('json'), c.req.valid('query').workspace), 200),
      )
      .post('/integrations/jira/states', integrations, onlyJson, inWorkspace, json(), anyObject(), async (c) =>
        c.json(await trackerStatesSave(c.env.session.login, 'jira', c.req.valid('json'), c.req.valid('query').workspace), 200),
      )
      .post('/integrations/jira/states/read', integrations, onlyJson, inWorkspace, json(), anyObject(), async (c) =>
        c.json(await trackerStatesRead('jira', c.req.valid('json'), c.req.valid('query').workspace), 200),
      )
      .post('/integrations/linear/states', integrations, onlyJson, inWorkspace, json(), anyObject(), async (c) =>
        c.json(await trackerStatesSave(c.env.session.login, 'linear', c.req.valid('json'), c.req.valid('query').workspace), 200),
      )
      .post('/integrations/linear/states/read', integrations, onlyJson, inWorkspace, json(), anyObject(), async (c) =>
        c.json(await trackerStatesRead('linear', c.req.valid('json'), c.req.valid('query').workspace), 200),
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
      .get('/workspaces/:slug/repos/branches', workspaces, async (c) => c.json(await repoBranchesView(c.req.param('slug') ?? ''), 200))
      .get('/workspaces/:slug/repos/reachable', workspaces, async (c) => c.json(await reachableRepos(c.req.param('slug') ?? ''), 200))
      .post('/workspaces/:slug/repos/add', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await addRepoTo(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      .post('/workspaces/:slug/repos/remove', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await removeRepoFrom(c.env.session.login, c.req.valid('json')), 200),
      )
      .post('/workspaces/:slug/claude', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await connectWorkspaceClaude(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      .post('/workspaces/:slug/claude/remove', workspaces, onlyJson, async (c) =>
        c.json(await removeWorkspaceClaude(c.env.session.login, c.req.param('slug') ?? ''), 200),
      )
      // A workspace's Claude or Codex through a gateway (#1302): `agent` says whose, Claude's without it.
      .post('/workspaces/:slug/gateways', workspaces, onlyJson, json(), anyObject(), async (c) => {
        const { id } = await connectWorkspaceGateway(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json'));
        // `connected`: the one added, for the page to ask its levels.
        return c.json({ ...((await workspacesView()) as object), connected: id }, 200);
      })
      .get('/workspaces/:slug/gateways/:id', workspaces, async (c) => c.json(await workspaceGatewayState(c.req.param('slug') ?? '', c.req.param('id')), 200))
      .post('/workspaces/:slug/gateways/:id/check', workspaces, onlyJson, async (c) =>
        c.json(await checkWorkspaceGateway(c.env.session.login, c.req.param('slug') ?? '', c.req.param('id')), 200),
      )
      .post('/workspaces/:slug/gateways/:id/remove', workspaces, onlyJson, async (c) => {
        await removeWorkspaceGateway(c.env.session.login, c.req.param('slug') ?? '', c.req.param('id'));
        return c.json(await workspacesView(), 200);
      })
      .post('/workspaces/:slug/gateways/:id/models', workspaces, onlyJson, json(), anyObject(), async (c) => {
        await chooseGatewayModels(c.env.session.login, c.req.param('slug') ?? '', c.req.param('id'), c.req.valid('json'));
        return c.json(await agentModelsView(), 200);
      })
      .post('/workspaces/:slug/gateways/:id', workspaces, onlyJson, json(), anyObject(), async (c) => {
        await editWorkspaceGateway(c.env.session.login, c.req.param('slug') ?? '', c.req.param('id'), c.req.valid('json'));
        return c.json(await workspacesView(), 200);
      })
      // A workspace's Codex (#1019).
      .post('/workspaces/:slug/codex/login', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await startWorkspaceCodexLogin(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      .post('/workspaces/:slug/codex/remove', workspaces, onlyJson, async (c) =>
        c.json(await removeWorkspaceCodex(c.env.session.login, c.req.param('slug') ?? ''), 200),
      )
      .post('/workspaces/:slug/codex', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await useWorkspaceCodex(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      .get('/codex', workspaces, async (c) => c.json(await codexAccountsView(), 200))
      .get('/codex/:account/login', workspaces, async (c) => c.json(codexLoginState(c.req.param('account')), 200))
      .post('/codex/:account/login/cancel', workspaces, onlyJson, async (c) =>
        c.json(cancelWorkspaceCodexLogin(c.env.session.login, c.req.param('account')), 200),
      )
      .post('/codex/:account/quota', workspaces, onlyJson, async (c) => c.json(await measureCodexAccount(c.env.session.login, c.req.param('account')), 200))
      // A workspace's instructions for ronin's skills (#739).
      .get('/workspaces/:slug/skills', workspaces, async (c) => c.json(await skillsView(c.req.param('slug') ?? ''), 200))
      .post('/workspaces/:slug/skills', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await saveSkillInstruction(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      .get('/workspaces/:slug/models', workspaces, async (c) => c.json(await modelsPageView(c.req.param('slug') ?? ''), 200))
      .post('/workspaces/:slug/models', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setWorkspaceLevel(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
      )
      .post('/workspaces/:slug/models/task', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setTaskLevel(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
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
      .post('/accounts/:account/token', accounts, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setAccountToken(c.env.session.login, c.req.param('account'), c.req.valid('json'), await loadRepos()), 200),
      )
      .post('/accounts/:account/token/remove', accounts, onlyJson, async (c) =>
        c.json(await removeAccountToken(c.env.session.login, c.req.param('account'), await loadRepos()), 200),
      )
      .post('/accounts/:account/quota/probe', accounts, onlyJson, async (c) =>
        c.json(await probeAccountQuota(c.env.session.login, c.req.param('account'), await loadRepos()), 200),
      )

      .get('/models', accounts, async (c) => c.json(await agentModelsView(), 200))
      .post('/models/:integration/:account', accounts, onlyJson, async (c) =>
        c.json(await askAgentModels(c.env.session.login, c.req.param('integration'), c.req.param('account')), 200),
      )
      .post('/models/:integration/:account/levels', workspaces, onlyJson, json(), anyObject(), async (c) =>
        c.json(await setAgentLevel(c.env.session.login, c.req.param('integration'), c.req.param('account'), c.req.valid('json')), 200),
      )
      .post('/values', onlyJson, json(), anyObject(), settings, async (c) => c.json(await setValue(c.env.session.login, c.req.valid('json')), 200))
  );
}
