// The demo's guard (#1018): refuses to start if a real credential or a real
// GitHub address is in the environment. The demo never touches real services.
//   node dist/apps/cli/demo-guard.js   prints the reasons and exits with 1
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REAL_CREDENTIALS = [
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'GMAIL_APP_PASSWORD',
  // gh reads both, and they win over GH_TOKEN for their hosts.
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
] as const;

// The demo's own database: the `postgres` service of compose.demo.yml.
const DEMO_DATABASE_HOST = 'postgres';

// Variables with a real credential whose name depends on the connection.
const REAL_CREDENTIAL_NAMES = /^(LINEAR_API_KEY|ANTHROPIC_API_KEY_|JIRA_.*(TOKEN|API_KEY))/;

// GitHub and everything under it, and GitHub's content domain.
const REAL_GITHUB_DOMAINS = ['github.com', 'githubusercontent.com'];

const reason = (variable: string, what: string): string => `La demo no arranca: ${variable} ${what}`;

// A blank value (empty or only whitespace) is the same as missing.
const isSet = (value: string | undefined): value is string => value !== undefined && value.trim() !== '';

const isRealGithubHost = (host: string): boolean => REAL_GITHUB_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));

function hostOf(url: string): string | null {
  try {
    return new URL(url.trim()).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return null;
  }
}

/** The reasons not to start the demo; empty if the environment is fine. */
export function demoGuard(env: NodeJS.ProcessEnv): string[] {
  const reasons: string[] = [];

  for (const name of REAL_CREDENTIALS) {
    if (isSet(env[name])) reasons.push(reason(name, 'tiene una credencial real. Hay que quitarla del entorno'));
  }

  for (const name of ['RONIN_GITHUB_APP_ID', 'RONIN_GITHUB_APP_KEY_PATH']) {
    if (isSet(env[name])) reasons.push(reason(name, 'tiene la credencial de una GitHub App real. Hay que quitarla del entorno'));
  }

  for (const [name, value] of Object.entries(env)) {
    if (REAL_CREDENTIAL_NAMES.test(name) && isSet(value)) reasons.push(reason(name, 'tiene una credencial real. Hay que quitarla del entorno'));
  }

  const codexHome = isSet(env.CODEX_HOME) ? env.CODEX_HOME : join(homedir(), '.codex');
  if (existsSync(join(codexHome, 'auth.json'))) {
    reasons.push(reason('CODEX_HOME', `tiene un login de Codex real (${join(codexHome, 'auth.json')})`));
  }

  const demoToken = env.RONIN_DEMO_TOKEN;
  if (!isSet(demoToken)) {
    reasons.push(reason('RONIN_DEMO_TOKEN', 'falta: es el token del simulador de GitHub'));
  } else {
    for (const name of ['RONIN_GITHUB_TOKEN', 'GH_TOKEN'] as const) {
      if (env[name] !== demoToken) reasons.push(reason(name, 'no es el token del simulador (RONIN_DEMO_TOKEN)'));
    }
  }

  const apiUrl = env.RONIN_GITHUB_API_URL;
  if (!isSet(apiUrl)) {
    reasons.push(reason('RONIN_GITHUB_API_URL', 'falta: tiene que apuntar al simulador de GitHub'));
  } else {
    const host = hostOf(apiUrl);
    if (host === null) reasons.push(reason('RONIN_GITHUB_API_URL', `no es una dirección válida: ${apiUrl}`));
    else if (isRealGithubHost(host)) reasons.push(reason('RONIN_GITHUB_API_URL', `apunta a ${host}, que es GitHub de verdad`));
  }

  // gh would talk to that host instead of the simulator.
  if (isSet(env.GH_HOST)) reasons.push(reason('GH_HOST', 'apunta gh a otro GitHub. Hay que quitarla del entorno'));

  const databaseUrl = env.DATABASE_URL;
  if (!isSet(databaseUrl)) {
    reasons.push(reason('DATABASE_URL', `falta: tiene que apuntar a la base de la demo (${DEMO_DATABASE_HOST})`));
  } else {
    const host = hostOf(databaseUrl);
    if (!host) reasons.push(reason('DATABASE_URL', 'no es una dirección válida con un host'));
    else if (host !== DEMO_DATABASE_HOST) reasons.push(reason('DATABASE_URL', `apunta a ${host}, que no es la base de la demo (${DEMO_DATABASE_HOST})`));
  }

  const command = env.CLAUDE_COMMAND;
  if (!isSet(command) || !command.endsWith('scripted-claude')) {
    reasons.push(reason('CLAUDE_COMMAND', 'no es scripted-claude, el claude de la demo'));
  }

  if (!isSet(env.RONIN_MAIL_DIR)) {
    reasons.push(reason('RONIN_MAIL_DIR', 'falta: sin él los correos saldrían de verdad'));
  }

  return reasons;
}

// Fail closed: realpaths, so a symlink or a relative path still runs the guard.
function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;

  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return true;
  }
}

if (isMain()) {
  const reasons = demoGuard(process.env);

  if (reasons.length > 0) {
    for (const line of reasons) console.error(line);
    process.exit(1);
  }
}
