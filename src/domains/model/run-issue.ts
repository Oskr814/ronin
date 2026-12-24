import { randomUUID } from 'node:crypto';
import { activeRepo } from '@platform/agents/repo-context.js';
import { createIssue, type OpenedIssue } from '@platform/actions/executors.js';
import { signedFor } from './repo-code.js';
import { createTrackerWork, delegateRepoIssue, otherTracker } from './tracker-work.js';
import type { Asker } from './types.js';
import { modelWrites } from './writes.js';

// An issue an agent opens because someone asked it to (issue.create): in the
// tracker of the repo's workspace, whichever it is (#1294), and handed to
// ronin in the model when they asked for that too. `by`: who asked, when
// it's known; `asker`, when they asked with another account.
export async function openRunIssue(
  input: { title: string; body: string; assignRonin: boolean },
  by: string | null = null,
  asker?: Asker,
): Promise<OpenedIssue> {
  const repo = activeRepo().productRepo;
  const tracker = await otherTracker(repo);
  if (!tracker) {
    const issue = await createIssue(input.body, input.title);
    if (input.assignRonin) await delegateRepoIssue(repo, issue.number, { by, ...(asker ? { asker } : {}) });

    return { ...issue, key: `#${issue.number}` };
  }

  const body = signedFor(tracker.issues, input.body);
  const { work } = await createTrackerWork(tracker.db, repo, { title: input.title, body }, `run-issue:${randomUUID()}`, { by });
  if (input.assignRonin) await modelWrites('agent').delegate(work.ref, by, asker ? { asker } : {});

  return { key: work.key, url: work.url };
}
