import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { log } from '@platform/logger.js';
import { host } from '@platform/host/host.js';
import { keptConfigDir, makeRunConfigDir, removeRunConfigDir } from '@platform/claude/run-config.js';
import type { AgentMcpConfig, AgentRunUser, AgentSubagents } from '../contract/agent.js';
import { agentGatewayOf } from '@platform/claude/claude-tokens.js';

// The CODEX_HOME of a Codex run (#921): a directory of its own, like a
// Claude run's config (claude/run-config.ts), with what ronin gives the run
// and nothing of the account's but its login. What codex reads there:
//
//   config.toml     the run's settings: its sandbox, its effort, the MCP
//                   servers the task gets (only those), no bundled skills.
//   auth.json       the account's login (`codex login`), copied in; codex
//                   refreshes its token in place, so a newer one goes back
//                   to the account when the run ends.
//   skills/         ronin's skills, named `ronin:<skill>` as the prompts
//                   name them (Claude gets them the same from its plugin).
//   agents/         the subagents the task may launch, one file each.
//   sessions/       where codex keeps its sessions: what a conversation
//                   resumes, when the directory is kept (keep.dir).

export type CodexSandbox = 'danger-full-access' | 'workspace-write' | 'read-only';

export interface CodexHomeSetup {
  sandbox: CodexSandbox;
  effort?: string;
  // ronin's skills: the plugin's directory (plugin/), its skills under skills/.
  pluginDir?: string;
  subagents?: AgentSubagents;
  mcp?: AgentMcpConfig;
  // A gateway in front of the models (#1302): codex talks to its URL, with
  // the key in GATEWAY_KEY_ENV, instead of the account's login.
  gateway?: string;
}

export const GATEWAY_KEY_ENV = 'RONIN_GATEWAY_KEY';

// A run without its account's login: nothing to retry until someone logs in.
export class CodexLoginMissingError extends Error {}

// The account's own CODEX_HOME: where `codex login` left its auth.json.
export const accountHome = (home: string): string => home || process.env.CODEX_HOME || join(homedir(), '.codex');

// A TOML value: strings as basic strings (JSON's escapes are TOML's), lists
// and tables inline.
function toml(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map(toml).join(', ')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    return `{ ${entries.map(([k, v]) => `${JSON.stringify(k)} = ${toml(v)}`).join(', ')} }`;
  }

  return '""';
}

export function codexConfigToml(setup: CodexHomeSetup): string {
  const lines = [
    '# Written by ronin for this run (#921).',
    'approval_policy = "never"',
    `sandbox_mode = ${toml(setup.sandbox)}`,
    ...(setup.effort ? [`model_reasoning_effort = ${toml(setup.effort)}`] : []),
    'check_for_update_on_startup = false',
    'cli_auth_credentials_store = "file"',
    ...(setup.gateway ? ['model_provider = "ronin_gateway"'] : []),
    '',
    '[skills.bundled]',
    'enabled = false',
  ];
  if (setup.gateway)
    lines.push(
      '',
      '[model_providers.ronin_gateway]',
      'name = "Gateway"',
      `base_url = ${toml(`${setup.gateway}/v1`)}`,
      `env_key = ${toml(GATEWAY_KEY_ENV)}`,
      'wire_api = "responses"',
    );
  for (const [name, server] of Object.entries(setup.mcp?.mcpServers ?? {})) {
    lines.push('', `[mcp_servers.${JSON.stringify(name)}]`, `command = ${toml(server.command)}`);
    if (server.args?.length) lines.push(`args = ${toml(server.args)}`);
    if (server.env && Object.keys(server.env).length) lines.push(`env = ${toml(server.env)}`);
  }

  return `${lines.join('\n')}\n`;
}

// A subagent as codex reads it from agents/<name>.toml. Its tools aren't
// narrowed: codex gives a subagent the session's.
export function codexAgentToml(name: string, def: AgentSubagents[string], model?: string): string {
  return [
    `name = ${toml(name)}`,
    `description = ${toml(def.description)}`,
    ...(model ? [`model = ${toml(model)}`] : []),
    `developer_instructions = ${toml(def.prompt)}`,
    '',
  ].join('\n');
}

// A subagent's file name: what codex accepts of its name.
const fileName = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, '-');

// ronin's skills, each as `ronin:<skill>`.
async function writeSkills(home: string, pluginDir: string): Promise<void> {
  const source = join(pluginDir, 'skills');
  const names = await readdir(source).catch(() => [] as string[]);
  for (const name of names) {
    const skill = join(source, name);
    if (!(await stat(skill).catch(() => null))?.isDirectory()) continue;

    const target = join(home, 'skills', name);
    await cp(skill, target, { recursive: true });
    const file = join(target, 'SKILL.md');
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text !== null)
      await writeFile(
        file,
        text.replace(/^name:\s*(\S+)\s*$/m, (_, n: string) => `name: ${n.startsWith('ronin:') ? n : `ronin:${n}`}`),
      );
  }
}

// Everything ronin gives the run, in `home`. `mapModel` turns a subagent's
// model into codex's, or drops it.
export async function writeCodexHome(home: string, setup: CodexHomeSetup, mapModel: (model?: string) => string | undefined = (m) => m): Promise<void> {
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'config.toml'), codexConfigToml(setup));
  await rm(join(home, 'skills'), { recursive: true, force: true });
  await rm(join(home, 'agents'), { recursive: true, force: true });
  if (setup.pluginDir) await writeSkills(home, setup.pluginDir);

  const subagents = Object.entries(setup.subagents ?? {});
  if (subagents.length) await mkdir(join(home, 'agents'), { recursive: true });
  for (const [name, def] of subagents) await writeFile(join(home, 'agents', `${fileName(name)}.toml`), codexAgentToml(name, def, mapModel(def.model)));
}

// When a login was last refreshed, as auth.json says it.
async function refreshedAt(file: string): Promise<number> {
  try {
    const auth = JSON.parse(await readFile(file, 'utf8'));
    const at = Date.parse(String(auth.last_refresh ?? ''));
    return Number.isNaN(at) ? 0 : at;
  } catch {
    return -1;
  }
}

// The account's login, into the run's home.
async function lendLogin(account: string, from: string, home: string): Promise<void> {
  const source = join(from, 'auth.json');
  if (!(await host().fs.exists(source))) {
    throw new CodexLoginMissingError(`La cuenta de Codex «${account}» no tiene login. Corre \`codex login --device-auth\` con CODEX_HOME=${from}.`);
  }

  await copyFile(source, join(home, 'auth.json'));
}

// The run's login back to the account, when codex refreshed it during the
// run: the account's would otherwise keep a token that no longer works.
export async function returnLogin(from: string, home: string): Promise<void> {
  const run = join(home, 'auth.json');
  const account = join(from, 'auth.json');
  if ((await refreshedAt(run)) > (await refreshedAt(account))) await copyFile(run, account);
}

// Runs `fn` with the run's CODEX_HOME: one made for it, deleted however it
// ends, or `keep.dir`, kept for the next run of a conversation. As an
// agent's user, the user's (700) and made by root, like a Claude run's.
export async function withCodexHome<T>(
  opts: {
    account: string;
    home: string;
    runAs?: AgentRunUser;
    label: string;
    setup: CodexHomeSetup;
    mapModel?: (model?: string) => string | undefined;
    keep?: { dir?: string };
  },
  // `env`: what the run's environment adds: a gateway's key (#1302).
  fn: (codexHome: string, env: Record<string, string>) => Promise<T>,
): Promise<T> {
  const from = accountHome(opts.home);
  // Through a gateway: its URL and its key, no login to lend or give back.
  const gateway = await agentGatewayOf('codex', opts.account);
  const kept = opts.keep?.dir;
  let dir: string;
  if (kept) {
    if (opts.runAs) await keptConfigDir(kept, opts.runAs);
    else await mkdir(kept, { recursive: true, mode: 0o700 });
    dir = kept;
  } else dir = opts.runAs ? await makeRunConfigDir(opts.runAs) : await mkdtemp(join(tmpdir(), 'ronin-codex-'));

  try {
    await writeCodexHome(dir, gateway ? { ...opts.setup, gateway: gateway.baseUrl } : opts.setup, opts.mapModel);
    if (!gateway) await lendLogin(opts.account, from, dir);
    if (opts.runAs) await host().exec('chown', ['-R', `${opts.runAs.uid}:${opts.runAs.gid}`, dir]);

    return await fn(dir, gateway ? { [GATEWAY_KEY_ENV]: gateway.key } : {});
  } finally {
    if (!gateway) await returnLogin(from, dir).catch((error) => log.error(`[${opts.label}] no se pudo devolver el login de Codex a la cuenta`, error));
    // A kept directory keeps the sessions, never the login.
    if (kept) await rm(join(dir, 'auth.json'), { force: true }).catch(() => {});
    else await removeRunConfigDir(dir).catch((error) => log.error(`[${opts.label}] no se pudo borrar la configuración de la corrida`, error));
  }
}
