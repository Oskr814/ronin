import { rm } from 'node:fs/promises';
import { host, type ExecOptions } from '../host/host.js';

// The user an agent runs as (agent-user.ts, which leases them on the central
// node), made and wiped. Without ronin's config: a runner on another machine
// (#1340) uses it too.

export interface AgentUser {
  name: string;
  uid: number;
  gid: number;
  home: string;
}

// Where any user can write.
export const TEMP_DIRS = ['/tmp', '/var/tmp', '/dev/shm', '/run/lock', '/dev/mqueue'];

// How to run a command as that user: its ids and an environment of its own,
// nothing of ronin's.
export function asAgent(user: AgentUser, opts: ExecOptions = {}): ExecOptions {
  return {
    ...opts,
    uid: user.uid,
    gid: user.gid,
    env: { PATH: process.env.PATH, HOME: user.home, LANG: process.env.LANG ?? 'C.UTF-8', ...opts.env },
  };
}

// Every process of the uid, in both containers (they share the PID
// namespace). pgrep says when none is left.
export async function killAll(uid: number): Promise<void> {
  for (let attempt = 0; attempt < 25; attempt++) {
    await host()
      .exec('pkill', ['-KILL', '-U', String(uid)])
      .catch(() => {});
    const left = await host()
      .exec('pgrep', ['-U', String(uid)])
      .then(
        () => true,
        (error: { code?: number }) => (error.code === 1 ? false : Promise.reject(error)),
      );
    if (!left) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`quedan procesos del uid ${uid}`);
}

// What the uid has in this container: its HOME, and what it left where
// anyone writes.
export async function wipeHere(user: AgentUser): Promise<void> {
  await rm(user.home, { recursive: true, force: true });
  for (const dir of TEMP_DIRS) {
    if (!(await host().fs.exists(dir))) continue;
    await host().exec('find', [dir, '-xdev', '-mindepth', '1', '-uid', String(user.uid), '-prune', '-exec', 'rm', '-rf', '--', '{}', '+']);
  }
}

const made = new Map<number, Promise<void>>();

// The slot's user in this container's passwd: git and the tools an agent
// runs look it up. The same name and uid every time; only the lease is new.
export function makeUser(user: AgentUser): Promise<void> {
  let making = made.get(user.uid);
  if (!making) {
    making = (async () => {
      const existing = (
        await host()
          .exec('getent', ['passwd', String(user.uid)])
          .catch(() => ({ stdout: '' }))
      ).stdout.split(':')[0];
      if (existing && existing !== user.name) throw new Error(`el uid ${user.uid} de ${user.name} ya es de ${existing}`);
      if (!existing)
        await host().exec('useradd', [
          '--uid',
          String(user.uid),
          '--user-group',
          '--no-create-home',
          '--home-dir',
          user.home,
          '--shell',
          '/bin/bash',
          user.name,
        ]);
    })();
    made.set(user.uid, making);
    making.catch(() => made.delete(user.uid));
  }
  return making;
}
