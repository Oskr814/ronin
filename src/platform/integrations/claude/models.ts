import type { AgentModel } from '../contract/agent.js';
import { claudeEnv, spawnClaudeStream, type ClaudeStream } from './process.js';
import { withProbeConfig } from './probe.js';

// The models of a Claude account (#1019): the control request `initialize`
// of a `claude -p` in stream-json answers them, before any turn, so
// without spending its quota. Per model: `value` (what goes in --model: an
// alias like opus or a full id), `resolvedModel`, `displayName`,
// `supportedEffortLevels` and `overflow` in the older ones. The entry
// `default` names no model of its own: the alias it resolves to is the
// default one.

export const MODELS_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config'];
const REQUEST_ID = 'ronin-models';
const DEFAULT_TIMEOUT_MS = 30_000;

const str = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined);

export function claudeModelsOf(raw: unknown): AgentModel[] {
  if (!Array.isArray(raw)) return [];

  const entries = raw as any[];
  const defaultModel = str(entries.find((m) => m?.value === 'default')?.resolvedModel);
  const models: AgentModel[] = [];
  let defaultTaken = false;
  for (const m of entries) {
    const value = str(m?.value);
    if (!value || value === 'default') continue;

    const older = m.overflow === true;
    const isDefault = !older && !defaultTaken && defaultModel !== undefined && str(m.resolvedModel) === defaultModel;
    if (isDefault) defaultTaken = true;
    const efforts =
      m.supportsEffort === false || !Array.isArray(m.supportedEffortLevels) ? [] : (m.supportedEffortLevels as unknown[]).filter((e) => typeof e === 'string');
    models.push({
      value,
      name: str(m.displayName) ?? value,
      ...(isDefault ? { default: true } : {}),
      ...(older ? { older: true } : {}),
      efforts: efforts as string[],
    });
  }

  return models;
}

export interface ClaudeModelsOptions {
  account: string;
  claudeConfigDir: string;
  command: string;
  baseEnv: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

// Asked as the probe runs (probe.ts): with the account's token in a config
// of its own, else with its login. The process goes once it answers.
export function readClaudeModels(opts: ClaudeModelsOptions): Promise<AgentModel[]> {
  const label = `modelos ${opts.account}`;

  return withProbeConfig(opts.account, opts.claudeConfigDir, (cwd, vars) => {
    return new Promise<AgentModel[]>((resolve, reject) => {
      let stream: ClaudeStream | null = null;
      let settled = false;
      const done = (error: Error | null, models?: AgentModel[]) => {
        if (settled) return;

        settled = true;
        clearTimeout(timer);
        const stopped = stream ? stream.stop(1_000) : Promise.resolve();
        void stopped.then(() => (error ? reject(error) : resolve(models!)));
      };
      const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      const timer = setTimeout(() => done(new Error(`claude no respondió en ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);

      spawnClaudeStream({
        command: opts.command,
        cwd,
        args: MODELS_ARGS,
        env: claudeEnv(opts.baseEnv, vars, true),
        label,
        onEvent: (event) => {
          if (event?.type !== 'control_response' || event.response?.request_id !== REQUEST_ID) return;
          if (event.response.subtype !== 'success') return done(new Error(String(event.response.error ?? 'claude no dio los modelos')));

          done(null, claudeModelsOf(event.response.response?.models));
        },
        onExit: (why) => done(new Error(why)),
      }).then(
        (s) => {
          stream = s;
          s.send({ type: 'control_request', request_id: REQUEST_ID, request: { subtype: 'initialize' } });
        },
        (error: Error) => done(error),
      );
    });
  });
}
