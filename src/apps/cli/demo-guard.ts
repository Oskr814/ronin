// The demo's guard (#1018): refuses to start if a real credential or a real
// GitHub address is in the environment. The demo never touches real services.
//   node dist/apps/cli/demo-guard.js   prints the reasons and exits with 1
import { fileURLToPath } from 'node:url';

const REAL_CREDENTIALS = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GMAIL_APP_PASSWORD'] as const;

const REAL_GITHUB_HOSTS = ['github.com', 'api.github.com'];

const reason = (variable: string, what: string): string => `La demo no arranca: ${variable} ${what}`;

const isSet = (value: string | undefined): value is string => value !== undefined && value !== '';

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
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
    else if (REAL_GITHUB_HOSTS.includes(host)) reasons.push(reason('RONIN_GITHUB_API_URL', `apunta a ${host}, que es GitHub de verdad`));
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const reasons = demoGuard(process.env);

  if (reasons.length > 0) {
    for (const line of reasons) console.error(line);
    process.exit(1);
  }
}
