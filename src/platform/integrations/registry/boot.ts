import { config, defaultGithubLogin, defaultGithubToken, resolveGithubIdentity } from '@platform/config/config.js';
import { currentRepo } from '@platform/agents/repo-context.js';
import { identityOf, loadIdentities } from './identities.js';
import { forgetChangedConnections } from './registry.js';
import { log } from '@platform/logger.js';
import { setGitToken } from '@platform/host/host.js';
import { CLAUDE_TOKEN_PURPOSE } from '@platform/claude/claude-tokens.js';
import { codeApp, codeCredential, githubConnection, migrateCredentials, type Querier } from './credentials.js';
import { install, isOwner } from '@platform/config/reach.js';

// At the start of the processes that start the rest (the server and the
// runner, #501): what still lives elsewhere moves into its connection once,
// and the GitHub token ronin works with is its code connection's. It's left
// where gh, git and every process started from here read it
// (RONIN_GITHUB_TOKEN, GH_TOKEN, config.githubToken), so they keep working
// as before. After the move, a team's .env token isn't read: the
// connection's is the one, and it's changed in Ajustes → Workspaces.
//
// In personal mode it's the same (#1393): the token or the App is chosen in
// Ajustes, and nothing in the environment replaces it.
export async function bootCredentials(db: Querier): Promise<void> {
  gitWithRepoToken();
  const key = config.connectionsKey;
  if (!key) {
    log.error('integraciones: falta RONIN_CONNECTIONS_KEY en .env: las credenciales no se pueden guardar ni abrir, y ronin no toma trabajo');
    return;
  }

  const moved = await migrateCredentials(db, {
    key,
    env: process.env,
    sessionSecret: config.dashboard.sessionSecret,
    claudeTokenPurpose: CLAUDE_TOKEN_PURPOSE,
  });
  if (moved.length) log.info(`integraciones: credenciales guardadas en la base: ${moved.join(', ')}`);

  if (!(await applyGithubApp(db, key))) await applyTokenLogin(db);
  useRepoIdentities();
  await loadIdentities(db, key).catch((error) => log.error('integraciones: no se pudo leer el GitHub de cada workspace', error));
  const token = await codeCredential(db, key);
  if (!token) return;
  if (process.env.RONIN_GITHUB_TOKEN && process.env.RONIN_GITHUB_TOKEN !== token && !config.githubApp.login) {
    log.info('integraciones: RONIN_GITHUB_TOKEN de .env no es el de la conexión de código: se usa el de la conexión');
  }
  applyGithubToken(token);
}

// Each workspace's own GitHub (#688): config's token and login, in a repo's
// context, are those of its workspace's connection.
function useRepoIdentities(): void {
  resolveGithubIdentity(() => identityOf(currentRepo()?.productRepo));
}

// The token every GitHub call of this process and its children goes with.
// config is read-only for everyone else; this is where its token is set.
export function applyGithubToken(token: string): void {
  (config as { githubToken: string }).githubToken = token;
  process.env.RONIN_GITHUB_TOKEN = token;
  process.env.GH_TOKEN = token;
}

// With ronin's GitHub App as its code connection (#610), who ronin is: the
// App's bot is its login, the author of its commits (git reads it from the
// environment, in this process and the ones it starts), and its webhooks
// come signed with the App's secret. Without it, the .env's login and
// git's own config, as before.
export async function applyGithubApp(db: Querier, key: string): Promise<boolean> {
  const app = await codeApp(db, key);
  if (!app) return false;
  const c = config as { githubLogin: string; githubApp: { login: string; webhookSecret: string } };
  if (c.githubLogin !== app.login) log.info(`integraciones: ronin trabaja en GitHub como su App, ${app.login}`);
  c.githubLogin = app.login;
  c.githubApp.login = app.login;
  c.githubApp.webhookSecret = app.webhookSecret ?? '';
  process.env.RONIN_GITHUB_LOGIN = app.login;
  for (const who of ['AUTHOR', 'COMMITTER']) {
    process.env[`GIT_${who}_NAME`] = app.login;
    process.env[`GIT_${who}_EMAIL`] = app.email;
  }
  return true;
}

// Back to a token, a service account's (#610): ronin is that account again,
// and its commits go with git's own config.
// The login .env gave, before an App took its place: who ronin is again without it.
const ENV_LOGIN = process.env.RONIN_GITHUB_LOGIN ?? '';

// The code connection lost its credential (#610, removed in Ajustes): no
// token and no App, in this process and in what it starts next.
export function forgetGithubCredential(): void {
  // With one person, who ronin is until there's another credential.
  if (config.githubApp.login || install().people === 'one') forgetGithubApp(ENV_LOGIN || config.ownerLogin);
  applyGithubToken('');
  delete process.env.GH_TOKEN;
}

export function forgetGithubApp(login: string): void {
  const c = config as { githubLogin: string; githubApp: { login: string; webhookSecret: string } };
  c.githubLogin = login;
  c.githubApp.login = '';
  c.githubApp.webhookSecret = '';
  process.env.RONIN_GITHUB_LOGIN = login;
  for (const who of ['AUTHOR', 'COMMITTER']) {
    delete process.env[`GIT_${who}_NAME`];
    delete process.env[`GIT_${who}_EMAIL`];
  }
}

// With one person (#1393), whose the connection's token is: theirs, or an
// account of ronin's, which then signs its commits too. With a team, .env's
// login says it, as before.
async function applyTokenLogin(db: Querier): Promise<void> {
  const code = await githubConnection(db);
  if (code?.credential_sealed && typeof code.config.login === 'string') useTokenLogin(code.config.login);
}

export function useTokenLogin(login: string): void {
  if (install().people !== 'one' || !login || login.toLowerCase() === defaultGithubLogin().toLowerCase()) return;

  forgetGithubApp(login);
  if (isOwner(login)) return;

  for (const who of ['AUTHOR', 'COMMITTER']) {
    process.env[`GIT_${who}_NAME`] = login;
    process.env[`GIT_${who}_EMAIL`] = `${login}@users.noreply.github.com`;
  }
}

// A token changed in Ajustes → Workspaces while the process runs: the
// API applies it at once, and each process looks again every minute, so the
// runner and what it starts next go with the new one without a restart.
// Only when it opens and is another than the one in use. With the App, its
// installation token is minted again here before it runs out.
// git, in a repo whose workspace has its own GitHub (#688), with its token
// (platform/host/host.ts): the process's GH_TOKEN is the installation's.
function gitWithRepoToken(): void {
  setGitToken(() => identityOf(currentRepo()?.productRepo)?.token);
}

export async function refreshGithubToken(db: Querier): Promise<boolean> {
  gitWithRepoToken();
  const key = config.connectionsKey;
  if (!key) return false;
  if (!(await applyGithubApp(db, key))) await applyTokenLogin(db);
  useRepoIdentities();
  await loadIdentities(db, key).catch((error) => log.error('integraciones: no se pudo leer el GitHub de cada workspace', error));
  const token = await codeCredential(db, key);
  if (!token) {
    // Taken away in Ajustes while this process ran: it stops using it too.
    const code = await githubConnection(db);
    if (code && !code.credential_sealed && defaultGithubToken()) {
      forgetGithubCredential();
      log.info('integraciones: la conexión de código ya no tiene credencial: ronin no trabaja en GitHub hasta que tenga una');
      return true;
    }
    return false;
  }
  if (token === defaultGithubToken()) return false;
  applyGithubToken(token);
  log.info('integraciones: la conexión de código tiene un token nuevo: se usa desde ahora');
  return true;
}

export function watchGithubToken(db: Querier, everyMs = 60_000): () => void {
  const timer = setInterval(() => {
    refreshGithubToken(db).catch((error) => log.error('integraciones: no se pudo leer el token de la conexión de código', error));
    // The adapters keep the credential they were built with: the ones whose credential changed are built again.
    forgetChangedConnections().catch((error) => log.error('integraciones: no se pudo ver si cambió la credencial de una conexión', error));
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
