// The manifest's `agent.setup` (#1044): how to prepare the repo's
// environment for the agent's runs — a language the image doesn't bring
// (Ruby, a C compiler for native gems) and the dependencies its lint and
// tests need. ronin runs it once per repo and architecture, keeps what it
// leaves in a cache outside the agent's checkout, and every run gets it in
// its PATH and environment (setup.ts). It lives next to the apps in
// ronin.app.json, which domains/runtime parses; this part is the
// platform's, as the runs that use it are.
//
//   "agent": {
//     "setup": {
//       "steps": [{ "run": "mise install", "name": "lenguaje" }, { "run": "bundle install" }],
//       "rerunOn": [".tool-versions", "Gemfile.lock"],
//       "path": ["{{tools}}/mise/shims"],
//       "env": { "MISE_DATA_DIR": "{{tools}}/mise", "BUNDLE_PATH": "{{tools}}/bundle" }
//     }
//   }
//
// `{{tools}}` is the cache's directory, the only template its values take.

export interface AgentSetupStep {
  run: string;
  name?: string;
  cwd?: string;
  timeoutSeconds?: number;
}

export interface AgentSetup {
  steps: AgentSetupStep[];
  // Globs over the repo's paths: when what they match changes on the base
  // branch, the setup runs again. Without it, only a change to the block does.
  rerunOn?: string[];
  // Put before the PATH, in this order.
  path?: string[];
  env?: Record<string, string>;
}

export const TOOLS_TEMPLATE = /\{\{\s*tools\s*\}\}/g;

// What the setup and the runs can't take from the block: ronin sets them.
const RESERVED_ENV = new Set(['PATH', 'HOME', 'RONIN_TOOLS']);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${where} falta o no es un string`);

  return value;
}

function strings(value: unknown, where: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${where} debe ser una lista no vacía`);

  return value.map((v, i) => str(v, `${where}[${i}]`));
}

// Only the templates ronin knows: a typo shouldn't reach the agent's PATH.
function templated(value: string, where: string): string {
  const unknown = [...value.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]).find((key) => key !== 'tools');
  if (unknown !== undefined) throw new Error(`${where}: variable de plantilla desconocida: {{${unknown}}} (solo {{tools}})`);

  return value;
}

function parseStep(raw: unknown, where: string): AgentSetupStep {
  if (!isObject(raw) || !('run' in raw)) throw new Error(`${where} debe ser un paso { "run": "…" }`);

  const step: AgentSetupStep = { run: templated(str(raw.run, `${where}.run`), `${where}.run`) };
  if (raw.name !== undefined) step.name = str(raw.name, `${where}.name`);
  if (raw.cwd !== undefined) step.cwd = str(raw.cwd, `${where}.cwd`);
  if (raw.timeoutSeconds !== undefined) {
    if (typeof raw.timeoutSeconds !== 'number' || !(raw.timeoutSeconds > 0)) throw new Error(`${where}.timeoutSeconds debe ser un número positivo`);
    step.timeoutSeconds = raw.timeoutSeconds;
  }

  return step;
}

// The manifest's `agent` value; undefined when it has none.
export function parseAgentBlock(raw: unknown, where = 'ronin.app.json.agent'): { setup?: AgentSetup } | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);
  if (raw.setup === undefined) return {};

  return { setup: parseAgentSetup(raw.setup, `${where}.setup`) };
}

export function parseAgentSetup(raw: unknown, where: string): AgentSetup {
  if (!isObject(raw)) throw new Error(`${where} no es un objeto`);
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) throw new Error(`${where}.steps debe ser una lista no vacía`);

  const setup: AgentSetup = { steps: raw.steps.map((s, i) => parseStep(s, `${where}.steps[${i}]`)) };
  const rerunOn = strings(raw.rerunOn, `${where}.rerunOn`);
  if (rerunOn) setup.rerunOn = rerunOn;

  const path = strings(raw.path, `${where}.path`);
  if (path) setup.path = path.map((p, i) => templated(p, `${where}.path[${i}]`));

  if (raw.env !== undefined) {
    if (!isObject(raw.env) || Object.values(raw.env).some((v) => typeof v !== 'string')) throw new Error(`${where}.env debe ser un objeto de strings`);

    const reserved = Object.keys(raw.env).find((key) => RESERVED_ENV.has(key));
    if (reserved) throw new Error(`${where}.env no puede definir ${reserved}${reserved === 'PATH' ? ' (va en `path`)' : ''}`);

    setup.env = Object.fromEntries(Object.entries(raw.env as Record<string, string>).map(([k, v]) => [k, templated(v, `${where}.env.${k}`)]));
  }

  return setup;
}

// The setup of a manifest's text, or null when it has none or doesn't
// parse (the parse error is the manifest's to report, where it's edited).
export function agentSetupOf(manifest: string | null): AgentSetup | null {
  if (!manifest) return null;

  try {
    const parsed = JSON.parse(manifest) as unknown;

    return (isObject(parsed) ? parseAgentBlock(parsed.agent)?.setup : undefined) ?? null;
  } catch {
    return null;
  }
}

export function renderTools(value: string, tools: string): string {
  return value.replace(TOOLS_TEMPLATE, tools);
}
