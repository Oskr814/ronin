import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { log } from '@platform/logger.js';
import type { AgentUser } from '@platform/agents/agent-user.js';
import { keptConfigDir, makeRunConfigDir, removeRunConfigDir } from '@platform/claude/run-config.js';
import { claudeAccountToken, claudeGatewayOf } from '@platform/claude/claude-tokens.js';
import { gatewayEnv, type Gateway } from './gateway.js';
import { ClaudeTokenMissingError } from './process.js';

async function withGatewayConfig<T>(
  gateway: Gateway,
  runAs: AgentUser | undefined,
  env: NodeJS.ProcessEnv,
  label: string,
  fn: (env: NodeJS.ProcessEnv) => Promise<T>,
  keep: { dir?: string },
): Promise<T> {
  if (keep.dir) {
    if (runAs) await keptConfigDir(keep.dir, runAs);
    return fn(gatewayEnv(env, gateway, keep.dir));
  }

  const runDir = runAs ? await makeRunConfigDir(runAs) : await mkdtemp(join(tmpdir(), 'ronin-claude-'));
  try {
    return await fn(gatewayEnv(env, gateway, runDir));
  } finally {
    const removed = runAs ? removeRunConfigDir(runDir) : rm(runDir, { recursive: true, force: true });
    await removed.catch((error) => log.error(`[${label}] no se pudo borrar la configuración de la corrida`, error));
  }
}

// Runs `fn` with the account's Claude config in `env`. As root, the
// account's own directory, with its `claude login`. As an agent's user, an
// empty one for the run and the account's token (run-config.ts), never the
// account's directory; deleted however the run ends. With `keep.dir`, that
// one instead, the user's and kept when the run ends: a conversation that
// resumes its agent's session in a later process (#772).
export async function withClaudeConfig<T>(
  account: string,
  claudeConfigDir: string | undefined,
  runAs: AgentUser | undefined,
  env: NodeJS.ProcessEnv,
  label: string,
  fn: (env: NodeJS.ProcessEnv) => Promise<T>,
  keep: { dir?: string } = {},
): Promise<T> {
  // An account behind a gateway (#1302) has no login of its own: its URL and its key.
  const gateway = await claudeGatewayOf(account);
  if (gateway) return withGatewayConfig(gateway, runAs, env, label, fn, keep);
  if (!runAs) return fn(claudeConfigDir ? { ...env, CLAUDE_CONFIG_DIR: claudeConfigDir } : env);

  const token = await claudeAccountToken(account);
  if (!token) {
    throw new ClaudeTokenMissingError(
      `La cuenta de Claude «${account}» no tiene token. Corre \`docker compose exec ronin claude setup-token\` y pega el token en Ajustes → Workspaces → Claude, en la cuenta.`,
    );
  }

  if (keep.dir) {
    await keptConfigDir(keep.dir, runAs);
    return fn({ ...env, CLAUDE_CONFIG_DIR: keep.dir, CLAUDE_CODE_OAUTH_TOKEN: token });
  }

  const runDir = await makeRunConfigDir(runAs);
  try {
    return await fn({ ...env, CLAUDE_CONFIG_DIR: runDir, CLAUDE_CODE_OAUTH_TOKEN: token });
  } finally {
    await removeRunConfigDir(runDir).catch((error) => log.error(`[${label}] no se pudo borrar la configuración de la corrida`, error));
  }
}
