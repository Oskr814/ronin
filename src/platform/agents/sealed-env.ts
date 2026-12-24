// What a sealed run keeps of ronin's environment: what the tools an agent
// runs need (git, gh, pnpm, playwright), none of ronin's secrets. Not
// Docker's: the services its tests need go through ronin's actions.
export const AGENT_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TERM',
  'TMPDIR',
  'TZ',
  'IS_SANDBOX',
  'DISABLE_AUTOUPDATER',
  'RONIN_AGENTS_DIR',
  'PLAYWRIGHT_BROWSERS_PATH',
  'RONIN_CHROMIUM',
];

export function sealedAgentEnv(base: NodeJS.ProcessEnv, vars: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of AGENT_ENV_KEYS) if (base[key] !== undefined) env[key] = base[key];
  return { ...env, ...vars };
}
