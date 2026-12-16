import { join } from 'node:path';
import { host } from '../host/host.js';
import type { AgentUser } from './agent-user.js';

// The run's output directory goes to the agent's user, with what ronin left
// there for it to read.
export async function handOutput(dir: string, user: AgentUser): Promise<void> {
  await host().fs.mkdir(dir, { recursive: true });
  await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, dir]);
  await host().exec('chmod', ['700', dir]);
}

// And back to root before the task reads it: the directory, moved aside in
// one step so nothing of the agent's can still change it, and only its
// regular files brought back — never a link, which could point root at a
// file the agent can't read (a review publishes what it finds there).
export async function reclaimOutput(dir: string): Promise<void> {
  const aside = `${dir}.agent-${Date.now()}`;
  await host().fs.rename(dir, aside);
  await host().fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const walk = async (from: string, to: string): Promise<void> => {
    for (const entry of await host().fs.readdir(from, { withFileTypes: true })) {
      if (entry.isFile()) {
        await host().fs.rename(join(from, entry.name), join(to, entry.name));
      } else if (entry.isDirectory()) {
        await host().fs.mkdir(join(to, entry.name), { recursive: true, mode: 0o700 });
        await walk(join(from, entry.name), join(to, entry.name));
      }
    }
  };
  try {
    await walk(aside, dir);
  } finally {
    await host().fs.rm(aside, { recursive: true, force: true });
  }
}
