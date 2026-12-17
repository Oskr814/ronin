import { copyFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { AgentUser } from '@platform/agents/agent-user.js';
import { host } from '@platform/host/host.js';

// The attachments of a conversation's messages, where its agent reads them:
// copies in the conversation's home, next to the agent's config and outside
// the checkout, its user's.

const dirOf = (home: string) => join(home, 'attachments');

// Each one by where ronin keeps it, and where the agent finds it.
export async function handFiles(home: string, user: AgentUser | null, messages: Array<{ attachments: Array<{ path: string }> }>): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const all = messages.flatMap((m) => m.attachments);
  if (!all.length) return files;

  const dir = dirOf(home);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const a of all) {
    const to = join(dir, basename(a.path));
    await copyFile(a.path, to);
    files.set(a.path, to);
  }
  await ownFiles(home, user);

  return files;
}

// The ones handed before, its user's again: the checkout may have another one now.
export async function ownFiles(home: string, user: AgentUser | null): Promise<void> {
  const dir = dirOf(home);
  if (user && (await host().fs.exists(dir))) await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, dir]);
}
