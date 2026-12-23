import { tmpdir } from 'node:os';
import { log } from '@platform/logger.js';
import { withCodexHome } from './home.js';
import { codexEnv, spawnCodexProcess } from './process.js';

// A `codex app-server` for a few questions and gone (#1019): what an
// account has, asked without a turn, so without spending its quota. The
// same JSON-RPC over stdio a conversation speaks (live.ts), with nothing of
// a thread: `initialize`, `initialized`, then the caller's calls. The
// process goes when they're answered, or when it takes too long.

export interface AppServerCalls {
  call(method: string, params?: unknown): Promise<any>;
}

export interface AppServerOptions {
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  label: string;
  timeoutMs?: number;
}

const CLIENT = { name: 'ronin', title: 'ronin', version: '1' };
const DEFAULT_TIMEOUT_MS = 30_000;

export function withAppServer<T>(opts: AppServerOptions, fn: (server: AppServerCalls) => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const child = spawnCodexProcess(opts.command, ['app-server'], { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
    let nextId = 0;
    let settled = false;
    const closed = new Promise<void>((done) => child.once('close', () => done()));

    const finish = (error: Error | null, value?: T) => {
      if (settled) return;

      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      child.kill('SIGTERM');
      void closed.then(() => (error ? reject(error) : resolve(value as T)));
    };
    const timer = setTimeout(
      () => finish(new Error(`codex app-server no respondió en ${Math.round((opts.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)} s`)),
      opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );

    const send = (message: unknown) => {
      if (child.stdin.writable) child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    const call = (method: string, params?: unknown) =>
      new Promise<any>((done, fail) => {
        const id = ++nextId;
        pending.set(id, { resolve: done, reject: fail });
        send({ id, method, params: params ?? null });
      });

    let buffer = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;

        let message: any;
        try {
          message = JSON.parse(line);
        } catch {
          log.info(`[${opts.label}] ${line}`);
          continue;
        }
        // Only answers to ronin's calls matter here: no turn, nothing to approve.
        if (message.id === undefined || message.method !== undefined) continue;

        const waiting = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) waiting?.reject(new Error(String(message.error.message ?? 'codex respondió con un error')));
        else waiting?.resolve(message.result);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => log.info(`[${opts.label}] ${chunk.toString().trim()}`));
    child.stdin.on('error', () => {});
    child.once('error', (error) => {
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      const why = new Error(`codex terminó (código ${code ?? '?'})`);
      for (const { reject: fail } of pending.values()) fail(why);
      pending.clear();
    });
    child.once('spawn', () => {
      void (async () => {
        await call('initialize', { clientInfo: CLIENT, capabilities: null });
        send({ method: 'initialized' });

        return fn({ call });
      })().then(
        (value) => finish(null, value),
        (error: Error) => finish(error),
      );
    });
  });
}

export interface AccountServerOptions {
  command: string;
  account: string;
  // The account's CODEX_HOME, where its login is.
  codexHome: string;
  // Where it runs: nothing of a repo's around it.
  cwd?: string;
  baseEnv?: NodeJS.ProcessEnv;
  // Only what the agent needs of ronin's environment (sealed), as a run.
  sealed?: boolean;
  timeoutMs?: number;
}

// An app-server with the account's login (#1019): in a CODEX_HOME made for
// it, which a refreshed token goes back to the account from (home.ts).
// Throws CodexLoginMissingError without a login.
export function withAccountAppServer<T>(opts: AccountServerOptions, fn: (server: AppServerCalls) => Promise<T>): Promise<T> {
  const label = `codex ${opts.account}`;

  return withCodexHome({ account: opts.account, home: opts.codexHome, label, setup: { sandbox: 'read-only' } }, (codexHome, extra) =>
    withAppServer(
      {
        command: opts.command,
        cwd: opts.cwd ?? tmpdir(),
        env: codexEnv(opts.baseEnv ?? process.env, { ...extra, CODEX_HOME: codexHome }, opts.sealed ?? true),
        label,
        ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
      },
      fn,
    ),
  );
}
