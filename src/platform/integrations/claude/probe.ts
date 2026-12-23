import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { claudeAccountToken, claudeGatewayOf } from '@platform/claude/claude-tokens.js';
import { removeRunConfigDir } from '@platform/claude/run-config.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { recordQuota } from '@platform/quotas/quotas.js';
import { claudeArgs, claudeEnv, spawnClaude, type ClaudeOutcome } from './process.js';
import { gatewayEnv } from './claude-config.js';
import { claudeQuotaKey } from './quota.js';

// A Claude account's quota asked again (#906): its quota only moves with
// a run's rate_limit_event, and while it's out no run starts, so a limit
// reset outside ronin (a new plan, extra usage) went unseen until the reset
// ronin had. Asked from Ajustes → Claude: the smallest run there is — the
// smallest model, no tools, one word — which measures the account as any
// run does (process.ts writes what it said before it ends).
//
// It goes as the account's runs go: with its token when it has one, in a
// config of its own that's deleted after; else with the account's login.
// What it found stays on the account's usage, as `probe`, for the page that
// asked.

export type ProbeOutcome = 'available' | 'exhausted' | 'failed';

export interface QuotaProbe {
  at: string;
  outcome: ProbeOutcome;
  // Why it failed, in claude's words.
  error?: string;
}

export const PROBE_PROMPT = 'Responde solo: ok';
const PROBE_TIMEOUT_MS = 2 * 60_000;

export interface ProbeOptions {
  account: string;
  claudeConfigDir: string;
  command?: string;
  baseEnv?: NodeJS.ProcessEnv;
  now?: () => Date;
  spawn?: typeof spawnClaude;
}

export async function probeClaudeAccount(opts: ProbeOptions): Promise<QuotaProbe> {
  const now = opts.now ?? (() => new Date());
  const label = `cuota ${opts.account}`;

  let probe: QuotaProbe;
  try {
    const outcome = await withProbeConfig(opts.account, opts.claudeConfigDir, (cwd, vars) =>
      (opts.spawn ?? spawnClaude)({
        command: opts.command ?? config.claudeCommand,
        cwd,
        args: claudeArgs(PROBE_PROMPT, { model: 'haiku', noTools: true }),
        env: claudeEnv(opts.baseEnv ?? process.env, vars, true),
        claudeConfigDir: opts.claudeConfigDir,
        label,
        timeoutMs: PROBE_TIMEOUT_MS,
      }),
    );
    probe = await settle(opts.account, outcome, now());
  } catch (error) {
    probe = { at: now().toISOString(), outcome: 'failed', error: (error as Error).message };
  }

  if (probe.error) log.error(`${label}: no se pudo volver a probar: ${probe.error}`);
  else log.info(`${label}: ${probe.outcome === 'available' ? 'tiene cuota' : 'sigue sin cuota'}`);
  await recordProbe(opts.account, opts.claudeConfigDir, probe);

  return probe;
}

// A run that answered had quota, whatever the last measurement said: the
// registry says so too, even when claude sent no rate_limit_event.
async function settle(account: string, outcome: ClaudeOutcome, at: Date): Promise<QuotaProbe> {
  const iso = at.toISOString();
  if (outcome.kind === 'limit') return { at: iso, outcome: 'exhausted' };
  if (outcome.kind !== 'succeeded') return { at: iso, outcome: 'failed', error: outcome.message.slice(0, 500) };

  await recordQuota({ resource: claudeQuotaKey(account), state: 'available', source: 'probe', measuredAt: iso });
  return { at: iso, outcome: 'available' };
}

// An empty directory to run in, nothing of a repo's around it (also where
// the models are asked, #1019). With the account's token it's also the
// run's config; else the account's login is.
export async function withProbeConfig<T>(account: string, claudeConfigDir: string, fn: (cwd: string, vars: Record<string, string>) => Promise<T>): Promise<T> {
  const [token, gateway] = await Promise.all([claudeAccountToken(account), claudeGatewayOf(account)]);
  const dir = await mkdtemp(join(tmpdir(), 'ronin-probe-'));
  try {
    // Through a gateway (#1302): its URL and its key.
    const vars: Record<string, string> = gateway
      ? (gatewayEnv({}, gateway, dir) as Record<string, string>)
      : token
        ? { CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_OAUTH_TOKEN: token }
        : claudeConfigDir
          ? { CLAUDE_CONFIG_DIR: claudeConfigDir }
          : {};
    return await fn(dir, vars);
  } finally {
    await removeRunConfigDir(dir).catch((error) => log.error(`cuota ${account}: no se pudo borrar la configuración de la prueba`, error));
  }
}

// On top of the account's last measurement, in one statement.
async function recordProbe(account: string, claudeConfigDir: string, probe: QuotaProbe): Promise<void> {
  try {
    const first = JSON.stringify({ account, claudeConfigDir, measuredAt: probe.at, probe });
    await getDb()
      .insertInto('claude_usage')
      .values({ account, data: first })
      .onConflict((oc) =>
        oc.column('account').doUpdateSet({
          data: sql<string>`claude_usage.data || ${JSON.stringify({ probe })}::jsonb`,
          updated_at: sql<string>`now()`,
        }),
      )
      .execute();
  } catch (error) {
    log.error(`cuota ${account}: no se pudo guardar la prueba`, error);
  }
}
