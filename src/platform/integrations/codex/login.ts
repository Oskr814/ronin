import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { codexEnv, spawnCodexProcess, type CodexProcessHandle } from './process.js';

// A Codex account's login from Ajustes (#1019): `codex login --device-auth`
// with the account's CODEX_HOME, as `scripts/local.sh codex-login` runs it
// in a terminal. codex prints a link and a one-time code; the page shows
// them, the person enters the code in the browser, and codex writes the
// account's auth.json and ends. One at a time per account, in the process
// that started it (the API): the page asks how it's going until it ends.
//
// What codex prints (codex-cli 0.175.0), with its colors:
//
//   1. Open this link in your browser and sign in to your account
//      https://auth.openai.com/codex/device
//   2. Enter this one-time code (expires in 15 minutes)
//      ABCD-EFGH1

export type CodexLoginStep = 'waiting' | 'done' | 'failed' | 'expired' | 'cancelled';

export interface CodexLoginState {
  account: string;
  step: CodexLoginStep;
  url?: string;
  code?: string;
  expiresAt?: string;
  // Why it failed, in codex's words or ronin's.
  error?: string;
  startedAt: string;
}

export interface DeviceAuth {
  url: string;
  code: string;
  expiresInMs: number;
}

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const DEFAULT_EXPIRY_MS = 15 * 60_000;
const START_TIMEOUT_MS = 30_000;

// The link, the code and how long it lasts, once codex printed them; null before.
export function parseDeviceAuth(output: string): DeviceAuth | null {
  const text = output.replace(ANSI, '');
  const url = /https?:\/\/[^\s)]+/.exec(text)?.[0];
  const code = /one-time code[^\n]*\n\s*([A-Z0-9]{3,}(?:-[A-Z0-9]{3,})+)\b/i.exec(text)?.[1] ?? /^\s*([A-Z0-9]{4,}-[A-Z0-9]{4,})\s*$/m.exec(text)?.[1];
  if (!url || !code) return null;

  const minutes = Number(/expires in (\d+) minutes?/i.exec(text)?.[1]);
  return { url, code, expiresInMs: Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : DEFAULT_EXPIRY_MS };
}

interface Session {
  state: CodexLoginState;
  child: CodexProcessHandle | null;
  timer: NodeJS.Timeout | null;
}

const sessions = new Map<string, Session>();

// How the account's login is going: null if none was started here.
export function codexLogin(account: string): CodexLoginState | null {
  return sessions.get(account)?.state ?? null;
}

// Its process, and the codex it started: the whole group.
function stop(session: Session): void {
  if (session.timer) clearTimeout(session.timer);
  session.timer = null;
  const pid = session.child?.pid;
  if (pid === undefined || session.child?.exitCode !== null) return;

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    session.child?.kill('SIGTERM');
  }
}

export function cancelCodexLogin(account: string): CodexLoginState | null {
  const session = sessions.get(account);
  if (!session) return null;
  if (session.state.step !== 'waiting') return session.state;

  session.state = { ...session.state, step: 'cancelled' };
  stop(session);
  log.info(`codex ${account}: se canceló el inicio de sesión`);

  return session.state;
}

// The account's folder, as codex needs it: only its user reads it, and its
// login goes to a file (the container has no keyring), as local.sh does.
async function prepareHome(home: string): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await chmod(home, 0o700);
  const config = join(home, 'config.toml');
  if (!(await host().fs.exists(config))) await writeFile(config, 'cli_auth_credentials_store = "file"\n', { mode: 0o600 });
}

export interface StartCodexLogin {
  command: string;
  account: string;
  // The account's CODEX_HOME, where its auth.json goes.
  home: string;
  // Once codex wrote the login: the account connected where it was asked.
  onDone: () => Promise<void>;
  baseEnv?: NodeJS.ProcessEnv;
  startTimeoutMs?: number;
  now?: () => Date;
}

// Starts it, or gives the one under way: answers once codex printed the
// link and the code. Rejects when codex ends or says nothing before.
export async function startCodexLogin(opts: StartCodexLogin): Promise<CodexLoginState> {
  const running = sessions.get(opts.account);
  if (running?.state.step === 'waiting') return running.state;

  // Taken before anything is awaited: a second click finds it under way.
  const now = opts.now ?? (() => new Date());
  const session: Session = { state: { account: opts.account, step: 'waiting', startedAt: now().toISOString() }, child: null, timer: null };
  sessions.set(opts.account, session);
  try {
    await prepareHome(opts.home);
  } catch (error) {
    session.state = { ...session.state, step: 'failed', error: (error as Error).message };
    throw error;
  }
  if (session.state.step !== 'waiting') return session.state;

  const env = codexEnv(opts.baseEnv ?? process.env, { CODEX_HOME: opts.home }, true);
  const child = spawnCodexProcess(opts.command, ['login', '--device-auth'], { cwd: opts.home, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  session.child = child;

  return new Promise((resolve, reject) => {
    let output = '';
    let shown = false;
    const fail = (error: string) => {
      session.state = { ...session.state, step: 'failed', error };
      if (!shown) reject(new Error(error));
    };
    const startTimer = setTimeout(() => {
      if (shown) return;
      stop(session);
      fail('codex no dio el código para iniciar sesión');
    }, opts.startTimeoutMs ?? START_TIMEOUT_MS);
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      if (shown) return;

      const auth = parseDeviceAuth(output);
      if (!auth) return;

      shown = true;
      clearTimeout(startTimer);
      const expiresAt = new Date(now().getTime() + auth.expiresInMs);
      session.state = { ...session.state, url: auth.url, code: auth.code, expiresAt: expiresAt.toISOString() };
      session.timer = setTimeout(() => {
        if (session.state.step !== 'waiting') return;
        session.state = { ...session.state, step: 'expired' };
        stop(session);
      }, auth.expiresInMs);
      resolve(session.state);
    };

    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    child.once('error', (error) => {
      clearTimeout(startTimer);
      fail(`no se pudo correr codex: ${error.message}`);
    });
    child.once('close', (code) => {
      clearTimeout(startTimer);
      if (session.timer) clearTimeout(session.timer);
      if (session.state.step !== 'waiting') return;

      if (code !== 0) {
        const said = output.replace(ANSI, '').trim().split('\n').slice(-3).join(' ').slice(0, 300);
        return fail(`codex terminó sin iniciar sesión (código ${code ?? '?'})${said ? `: ${said}` : ''}`);
      }
      void host()
        .fs.exists(join(opts.home, 'auth.json'))
        .then(async (signed) => {
          if (!signed) throw new Error('codex terminó, pero no dejó la sesión en su carpeta');
          await opts.onDone();
          session.state = { ...session.state, step: 'done' };
          log.info(`codex ${opts.account}: inició sesión`);
        })
        .catch((error: Error) => {
          log.error(`codex ${opts.account}: no se pudo terminar el inicio de sesión`, error);
          fail(error.message);
        });
    });
  });
}

// For tests: no login under way.
export function forgetCodexLogins(): void {
  for (const session of sessions.values()) stop(session);
  sessions.clear();
}
