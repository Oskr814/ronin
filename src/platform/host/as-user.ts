import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { spawn } from 'node:child_process';
import { APP_PROCESS_ENV } from '../workers/process.js';

export interface UserIds {
  uid?: number;
  gid?: number;
  // Supplementary groups. node drops them all when it changes the user, so
  // with any the command goes through setpriv (Linux, util-linux).
  groups?: readonly number[];
}

const SETPRIV = '/usr/bin/setpriv';
// The descriptor the shell reads its environment from. node's pipe is a
// socket: it can be read, not opened again by its path (/dev/fd).
const ENV_FD = 3;

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// The environment as the shell sets it. A name it can't have it wouldn't
// hand on to the command either.
const exports = (env: NodeJS.ProcessEnv): string =>
  Object.entries(env)
    .filter((entry): entry is [string, string] => entry[1] !== undefined && NAME.test(entry[0]))
    .map(([name, value]) => `export ${name}=${quote(value)}\n`)
    .join('');

// A shell command as that user. setpriv starts as root, and the environment
// may come from the product's code (LD_PRELOAD, PATH): root never runs with
// it. It goes through a pipe that the shell reads once it's the user, so it
// isn't in any command line either.
export function spawnShell(command: string, ids: UserIds, opts: SpawnOptions & { env: NodeJS.ProcessEnv; stdio: ['ignore', number, number] }): ChildProcess {
  const { uid, gid, groups } = ids;
  if (!groups?.length) return spawn('sh', ['-c', command], { ...opts, uid, gid });
  if (uid === undefined || gid === undefined) throw new Error('los grupos adicionales piden un usuario y un grupo');

  const drop = ['--reuid', String(uid), '--regid', String(gid), '--groups', groups.join(','), '--'];
  const script = `eval "$(/bin/cat <&${ENV_FD})"; exec ${ENV_FD}<&-; exec sh -c "$1"`;
  const mark = opts.env[APP_PROCESS_ENV];
  const child = spawn(SETPRIV, [...drop, '/bin/sh', '-c', script, 'sh', command], {
    ...opts,
    // The mark goes from the start: the runner's drain looks for it in /proc.
    env: mark === undefined ? {} : { [APP_PROCESS_ENV]: mark },
    stdio: [...opts.stdio, 'pipe'],
  });

  const pipe = child.stdio[ENV_FD] as NodeJS.WritableStream;
  // It ended before reading it: its exit says so.
  pipe.on('error', () => {});
  pipe.end(exports(opts.env));

  return child;
}
