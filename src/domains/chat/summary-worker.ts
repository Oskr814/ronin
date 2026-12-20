// The summary of a part that closed (summary.ts), in a process of its own:
// the tick launches it and goes on. It waits for a slot like any run, and
// holds the conversation's lock, so two never write the same one. Nothing
// imports this file: summary.ts names it by CHAT_SUMMARY_WORKER.
import { concurrencyFor } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { tryLockResource, unlockResource, withSlots } from '@platform/locks/locks.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { summarize } from './summary.js';

const { repo, conversation } = workerRequest<{ repo: string; conversation: string }>();

runWorker(`chat-summary ${conversation}`, () =>
  withProductRepo(repo, async () => {
    const resource = `chat-summary-${conversation}`;
    if (!(await tryLockResource(resource))) return;

    try {
      await withSlots('chat-summary', concurrencyFor(), {}, () => summarize(getDb(), conversation), 'resumen de un chat');
    } finally {
      await unlockResource(resource);
    }
  }),
);
