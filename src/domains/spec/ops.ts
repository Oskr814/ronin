import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from '@platform/db/db.js';
import { handFiles } from '@platform/agents/conversation/hand-files.js';
import { issueResource, unlockResource, waitLockResource } from '@platform/locks/locks.js';
import type { LiveCheckout } from '@platform/git/live-checkout.js';
import type { SpecOps } from './types.js';
import type { SpecFile, SpecSession } from './store.js';
import { localOps, type LocalSpec } from './local.js';
import { takeUntoldAsks } from './prototype-asks.js';
import { createPrototype, PrototypeBusy, PrototypeUnknown, takeUntold } from './prototypes.js';

// A Markdown file of the draft goes whole to Archivos up to this size.
const MAX_CONTENT_CHARS = 200_000;

// What a spec's conversation does outside the agent (conversation.ts's
// SpecOps): on its checkout, its clone of the specs git (#1141) and its
// prototypes, which `makePrototype` hands to the process's prototyper.
export function opsOf(
  db: Db,
  checkout: LiveCheckout,
  row: SpecSession,
  home: string,
  makePrototype: (n: number) => void,
  // Its clone of the workspace's specs git (#1141), inside the checkout.
  local: LocalSpec,
): SpecOps {
  const lock = issueResource(row.issue);
  // A Markdown file of the draft goes whole, as Archivos shows it rendered.
  const withContent = async (f: Pick<SpecFile, 'path' | 'status'>): Promise<Pick<SpecFile, 'content'>> => {
    if (f.status === 'removed' || !/\.(md|markdown)$/i.test(f.path)) return {};
    const text = await readFile(join(checkout.dir, f.path), 'utf8').catch(() => null);

    return text !== null && text.length <= MAX_CONTENT_CHARS ? { content: text } : {};
  };
  const onLocal = localOps(checkout, local, row);

  return {
    read: (file) => readFile(join(checkout.dir, row.specDir, file), 'utf8').catch(() => ''),
    // A turn holds the issue while it writes.
    exclusive: async (fn) => {
      await waitLockResource(lock);
      try {
        return await fn();
      } finally {
        await unlockResource(lock);
      }
    },
    publish: (message, expected) => onLocal.publish(message, expected),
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
    snapshot: () => onLocal.snapshot(),
    changedPaths: (from, to) => onLocal.changedPaths(from, to),
    restore: (tree, paths) => onLocal.restore(tree, paths),
    draft: async (tree, changedIn) => Promise.all((await onLocal.draft(tree, changedIn)).map(async (f) => ({ ...f, ...(await withContent(f)) }))),
    hand: (messages) => handFiles(home, checkout.user, messages),
  };
}
