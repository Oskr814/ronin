import { AGENT_ENV_KEYS } from '@platform/agents/sealed-env.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';

// The variables a person gives a preview (#1162). Anyone may put a secret
// there, so each is treated as one: its value only goes to the app's
// processes and containers. What ronin writes (the compose file, the app's
// state) has the names, and what it reads back is masked.

export type AppVars = Record<string, string>;

export const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

// What ronin's own docker and shell read from their environment, and what
// it sets for the app: a variable of a preview never replaces them.
const RESERVED = new Set([...AGENT_ENV_KEYS, 'CI', APP_PROCESS_ENV, 'PWD', 'ENV', 'BASH_ENV', 'SHELLOPTS', 'BASHOPTS', 'IFS', 'PS4']);
const RESERVED_PREFIX = /^(RONIN_|DOCKER_|COMPOSE_|BUILDKIT_|BUILDX_|LD_)/i;

export const reservedVar = (name: string) => RESERVED.has(name) || RESERVED_PREFIX.test(name);

export const hasVars = (vars: AppVars | undefined): vars is AppVars => vars !== undefined && Object.keys(vars).length > 0;

// For docker's CLI each goes under a name of ronin's, which the compose
// file refers to: none can be one docker itself reads.
const COMPOSE_PREFIX = 'RONIN_APP_VAR_';
const markerOf = (name: string) => `__${COMPOSE_PREFIX}${name}__`;
const referenceTo = (name: string) => `\${${COMPOSE_PREFIX}${name}-}`;
const MARKER = new RegExp(`__${COMPOSE_PREFIX}([A-Za-z0-9_]+?)__`, 'g');

export function composeVars(vars: AppVars = {}): Record<string, string> {
  return Object.fromEntries(Object.entries(vars).map(([name, value]) => [`${COMPOSE_PREFIX}${name}`, value]));
}

// What `docker compose config` resolves the product's file with: a marker
// in each value's place, so the value is never in what it prints.
export function markerEnv(names: string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, markerOf(name)]));
}

// The longest first: «A__B» has the marker of «A» at its start.
const resolveMarkers = (text: string, names: string[]) =>
  [...names].sort((a, b) => b.length - a.length).reduce((out, name) => out.replaceAll(markerOf(name), referenceTo(name)), text);

function inMap(map: unknown, names: string[]): unknown {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return map;

  return Object.fromEntries(Object.entries(map).map(([key, value]) => [key, typeof value === 'string' ? resolveMarkers(value, names) : value]));
}

// The resolved config with each service's variables by reference: all of
// them for a service built from the repository, and for any other only the
// ones its `environment` already names. Elsewhere in the file (a port, a
// volume) a variable isn't passed: its value would go past what
// confineCompose checked.
export function passVars(config: any, names: string[]): any {
  if (names.length === 0) return config;

  const services: Record<string, any> = {};
  for (const [service, definition] of Object.entries<any>(config.services ?? {})) {
    const environment = { ...((inMap(definition.environment, names) as Record<string, unknown> | undefined) ?? {}) };
    for (const name of names) if (definition.build || Object.hasOwn(environment, name)) environment[name] = referenceTo(name);

    const build = definition.build?.args ? { ...definition.build, args: inMap(definition.build.args, names) } : definition.build;
    services[service] = { ...definition, ...(Object.keys(environment).length ? { environment } : {}), ...(build ? { build } : {}) };
  }

  const passed = { ...config, services };
  const left = new Set([...JSON.stringify(passed).matchAll(MARKER)].map((match) => match[1]));
  if (left.size > 0)
    throw new Error(`el compose de la aplicación usa ${[...left].join(', ')} fuera de \`environment\`, y ahí una variable de la preview no se puede usar`);

  return passed;
}

// A step's environment: the preview's variables over the manifest's fixed
// ones, and never over one ronin fills in ({{…}}: a port, a URL).
export function stepEnv(templates: Record<string, string> | undefined, rendered: Record<string, string>, vars: AppVars = {}): Record<string, string> {
  const env: Record<string, string> = { ...rendered };
  for (const [name, value] of Object.entries(vars)) if (!reservedVar(name) && !filledByRonin(templates?.[name])) env[name] = value;

  return env;
}

export const filledByRonin = (template: string | undefined) => template?.includes('{{') ?? false;

// Shorter ones («true», «3000») are in any text: masking them would only garble it.
export const MASK_MIN = 6;

// Every way a value may come out as it is: itself, each of its lines, and
// escaped for JSON or a URL, or in base64. One transformed any other way
// isn't recognized.
function formsOf(value: string): string[] {
  const lines = value.split(/\r?\n/).map((line) => line.trim());
  const whole = [value, ...lines];

  return [...whole, ...whole.map((v) => JSON.stringify(v).slice(1, -1)), ...whole.map(encodeSafely), Buffer.from(value).toString('base64')].filter(
    (form) => form.length >= MASK_MIN,
  );
}

function encodeSafely(value: string): string {
  try {
    return encodeURIComponent(value);
  } catch {
    return value;
  }
}

export function maskVars(text: string, vars: AppVars = {}): string {
  const forms = Object.entries(vars)
    .flatMap(([name, value]) => formsOf(value).map((form) => ({ name, form })))
    .sort((a, b) => b.form.length - a.form.length);

  return forms.reduce((out, { name, form }) => out.replaceAll(form, () => `[${name} oculto]`), text);
}

// An error as it goes on: its message may have the log's last lines.
export function maskError(error: unknown, vars: AppVars = {}): unknown {
  if (!hasVars(vars)) return error;

  return new Error(maskVars(error instanceof Error ? error.message : String(error), vars));
}
