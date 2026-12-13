import { createHash } from 'node:crypto';
import { createIssue } from '@platform/github/github.js';
import { signedAs } from '@platform/integrations/contract/signature.js';
import { issuesOf, type RepoIssues } from '@platform/integrations/registry/issues-of.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { createTrackerWork, delegateRepoIssue, otherTracker, workByKey } from '@domains/model/tracker-work.js';
import { modelWrites } from '@domains/model/writes.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { issueRef } from './memory.js';
import type { IssueId } from './types.js';

// The issues an exploration opens, closes and writes on (#501, B7e): a
// GitHub issue of the repo, as always, or — when the repo's workspace has
// its issues in another tracker (Linear) — a work of the model, created in
// that tracker with origin `exploration` and handed to ronin, and closed and
// commented on through the model and the issues contract. The finding keeps
// the issue's number, or the work's key (ENG-12). A GitHub issue is closed
// and commented on through the repo's issues integration (issuesOf); it's
// still created by platform/github, with its labels, until ronin stops
// using them.

export interface NewExplorationIssue {
  title: string;
  body: string;
  labels: string[];
  // Once per key: a retry finds the one it made. With GitHub, the caller
  // looks for it first (by the key in its body), as it always did.
  key: string;
  options?: Record<string, unknown>;
}

// Created and handed to ronin: asking for it in the review was the decision.
// Returns its number or key, and its URL.
export async function openExplorationIssue(input: NewExplorationIssue): Promise<{ id: IssueId; url: string }> {
  const repo = activeRepo().productRepo;
  const tracker = await otherTracker(repo);
  if (!tracker) {
    const { number, url } = await createIssue(input.title, input.body, input.labels);
    // Handed to ronin in the model (#838), which assigns it where it can.
    await delegateRepoIssue(repo, number, { origin: 'exploration', ...(input.options ? { options: input.options } : {}), by: null });
    return { id: number, url };
  }

  const { id, work } = await createTrackerWork(tracker.db, repo, { title: input.title, body: input.body, labels: input.labels }, input.key, {
    origin: 'exploration',
    ...(input.options ? { options: input.options } : {}),
    by: null,
  });
  const { state } = await tracker.db.selectFrom('works').select('state').where('id', '=', id).executeTakeFirstOrThrow();
  // Once: a retry finds it already delegated (or being worked).
  if (state === 'new') await modelWrites('exploration').delegate(work.ref, null);

  return { id: work.key, url: work.url };
}

// A work of the repo's tracker by its key, or an error that says so.
async function workOf(key: string) {
  const repo = activeRepo().productRepo;
  const tracker = await otherTracker(repo);
  const work = tracker ? await workByKey(tracker.db, repo, key) : null;
  if (!work) throw new Error(`${key} no está en el modelo de ${repo}`);
  return work;
}

// Closed as not planned (discarded in the model), saying why. Returns false
// when it was closed already (GitHub's answer; the model takes it as it is).
export async function closeExplorationIssue(id: IssueId, comment: string): Promise<boolean> {
  if (typeof id === 'number') {
    const { tracker, ref } = await repoIssue(id);
    if ((await tracker.issues.get(ref)).status === 'closed') return false;

    await commentOnce(tracker, ref, comment);
    return tracker.issues.close(ref, 'not_planned', null);
  }

  const { ref } = await workOf(id);
  const writes = modelWrites('exploration');
  await writes.comment(ref, comment);
  await writes.close(ref, 'discarded', null);
  return true;
}

export async function commentOnExplorationIssue(id: IssueId, body: string): Promise<void> {
  if (typeof id === 'number') {
    const { tracker, ref } = await repoIssue(id);
    return void (await commentOnce(tracker, ref, body));
  }

  await modelWrites('exploration').comment((await workOf(id)).ref, body);
}

// A GitHub issue of the product repo by its number, in its issues integration.
async function repoIssue(number: number): Promise<{ tracker: RepoIssues; ref: ExternalRef }> {
  const repo = activeRepo().productRepo;
  const tracker = await issuesOf(repo);
  const ref = tracker.work(number);
  if (!ref) throw new Error(`los issues de ${repo} no se numeran por repositorio: no se encuentra el #${number}`);

  return { tracker, ref };
}

// ronin's comment, signed as the outbox signs (personal mode), once per
// issue and text: a retry finds the one it wrote.
async function commentOnce(tracker: RepoIssues, ref: ExternalRef, body: string): Promise<void> {
  const key = `exploration:${ref.id}:${createHash('sha256').update(body).digest('hex').slice(0, 16)}`;
  await tracker.issues.comment(ref, signedAs(tracker.issues.actor, body), key);
}

export { issueRef };
