import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Db } from '@platform/db/db.js';
import type { AgentUser } from '@platform/agents/agent-user.js';
import { host } from '@platform/host/host.js';
import { issueResource, unlockResource, waitLockResource } from '@platform/locks/locks.js';
import { changedPaths, pendingFiles, restore, snapshot, type LiveCheckout } from '@platform/git/live-checkout.js';
import type { SpecOps } from './types.js';
import { getSession, type SpecFile, type SpecSession } from './store.js';
import { readerPrompt } from './turn.js';
import { publish, remoteHead, takeRemote } from './branch.js';
import { openSpecPr } from './pr.js';
import { announce } from './milestones.js';
import { takeUntoldAsks } from './prototype-asks.js';
import { createPrototype, listPrototypes, PrototypeBusy, PrototypeUnknown, takeUntold } from './prototypes.js';

// A Markdown file of the draft goes whole to Archivos up to this size.
const MAX_CONTENT_CHARS = 200_000;

// What a spec's conversation does outside the agent (conversation.ts's
// SpecOps): on its checkout, its branch, its pull request and its
// prototypes, which `makePrototype` hands to the process's prototyper.
export function opsOf(
  db: Db,
  checkout: LiveCheckout,
  base: string,
  row: SpecSession,
  home: string,
  reader: (prompt: string) => Promise<string>,
  makePrototype: (n: number) => void,
): SpecOps {
  const lock = issueResource(row.issue);

  return {
    read: (file) => readFile(join(checkout.dir, row.specDir, file), 'utf8').catch(() => ''),
    // A turn holds the issue while it writes to the branch.
    exclusive: async (fn) => {
      await waitLockResource(lock);
      try {
        return await fn();
      } finally {
        await unlockResource(lock);
      }
    },
    sync: async () => {
      const remote = await remoteHead(checkout, row.branch);
      if (remote) await takeRemote(checkout, remote);
    },
    publish: async (message, expected) =>
      publish(checkout, { branch: row.branch, folder: row.specDir, message, expected: expected ?? (await remoteHead(checkout, row.branch)), base }),
    review: (earlier) => reader(readerPrompt(row.specDir, earlier)),
    prototype: async ({ instruction, by, of }) => {
      try {
        const made = await createPrototype(db, row, { instruction, requestedBy: by, ...(of !== undefined ? { of } : {}) });
        makePrototype(made.n);

        return { n: made.n };
      } catch (error) {
        if (error instanceof PrototypeBusy) return { busy: error.n };
        if (error instanceof PrototypeUnknown) return { unknown: error.n };
        throw error;
      }
    },
    untold: () => takeUntold(db, row.id),
    untoldAsks: () => takeUntoldAsks(db, row.id),
    lastPrototype: async () => (await listPrototypes(db, row.id)).filter((p) => p.status === 'done' && (p.html || p.shots.length)).at(-1) ?? null,
    openPr: async (input) => openSpecPr(db, (await getSession(db, row.id)) ?? row, input),
    announce: async (pr) => announce(db, (await getSession(db, row.id)) ?? row, { kind: 'pr', ...pr }),
    snapshot: () => snapshot(checkout),
    changedPaths: (from, to) => changedPaths(checkout, from, to),
    restore: (tree, paths) => restore(checkout, tree, paths),
    draft: async (tree, changedIn) => {
      const inFolder = (await changedPaths(checkout, base, tree)).filter((p) => p.startsWith(`${row.specDir}/`));
      const touched = new Map(inFolder.map((p) => [p, changedIn.has(p) ? [changedIn.get(p)!] : []]));
      const files = await pendingFiles(checkout, base, tree, touched);

      const withContent = async (f: Omit<SpecFile, 'changedIn' | 'content'>): Promise<Pick<SpecFile, 'content'>> => {
        if (f.status === 'removed' || !/\.(md|markdown)$/i.test(f.path)) return {};
        const text = await readFile(join(checkout.dir, f.path), 'utf8').catch(() => null);

        return text !== null && text.length <= MAX_CONTENT_CHARS ? { content: text } : {};
      };

      return Promise.all(files.map(async ({ requests, ...f }): Promise<SpecFile> => ({ ...f, changedIn: requests[0] ?? null, ...(await withContent(f)) })));
    },
    hand: (messages) => handAttachments(home, checkout.user, messages),
  };
}

// The attachments, copied where the agent's user reads them: its session's
// home, next to its Claude config, outside the checkout.
async function handAttachments(home: string, user: AgentUser | null, messages: Array<{ attachments: Array<{ path: string }> }>): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const all = messages.flatMap((m) => m.attachments);
  if (!all.length) return files;

  const dir = join(home, 'attachments');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const a of all) {
    const to = join(dir, basename(a.path));
    await copyFile(a.path, to);
    files.set(a.path, to);
  }
  if (user) await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, dir]);

  return files;
}
