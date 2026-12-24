import { randomUUID } from 'node:crypto';
import { signedAs } from '@platform/integrations/contract/signature.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { issueByNumber, numberedIssues } from '@platform/integrations/registry/numbered-issues.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { createTrackerWork, delegateRepoIssue, otherTracker, workByKey } from '@domains/model/tracker-work.js';
import { modelWrites } from '@domains/model/writes.js';
import { issueRef } from './memory.js';
import type { Asker } from '@domains/model/types.js';
import type { IssueId } from './types.js';

// The issues an exploration opens, closes and writes on (#501, B7e): a
// GitHub issue of the repo, as always, or — when the repo's workspace has
// its issues in another tracker (Linear) — a work of the model, created in
// that tracker with origin `exploration` and handed to ronin, and closed and
// commented on through the model and the issues contract. The finding keeps
// the issue's number, or the work's key (ENG-12). A GitHub issue is closed
// and commented on through its issues integration (issueByNumber, also once the
// workspace moved to another tracker), and created there too, as ronin (#970).

export interface NewExplorationIssue {
  title: string;
  body: string;
  // Once per key: a retry finds the one it made. With GitHub, the caller
  // looks for it first (by the key in its body), as it always did.
  key: string;
  options?: Record<string, unknown>;
  // Whose exploration it comes from: its issues go to the app's project (Ajustes → Repositorios).
  app?: string;
  // Who approved it, or asked for it: its responsible (#1371). Nobody, when
  // ronin opens it by itself.
  asker?: Asker;
}

// Created and handed to ronin: asking for it in the review was the decision.
// Returns its number or key, and its URL.
export async function openExplorationIssue(input: NewExplorationIssue): Promise<{ id: IssueId; url: string }> {
  const repo = activeRepo().productRepo;
  const asked = input.asker ? { asker: input.asker } : {};
  const tracker = await otherTracker(repo);
  if (!tracker) {
    const { number, url } = await createGithubIssue(repo, input.title, input.body);
    // Handed to ronin in the model (#838), which assigns it where it can.
    await delegateRepoIssue(repo, number, { origin: 'exploration', ...(input.options ? { options: input.options } : {}), ...asked, by: null });
    return { id: number, url };
  }

  const projectId = input.app ? await projectOfApp(tracker.issues, input.app) : null;
  const issue = { title: input.title, body: input.body, ...(projectId ? { projectId } : {}) };
  const { id, work } = await createTrackerWork(tracker.db, repo, issue, input.key, {
    origin: 'exploration',
    ...(input.options ? { options: input.options } : {}),
    by: null,
  });
  const { state } = await tracker.db.selectFrom('works').select('state').where('id', '=', id).executeTakeFirstOrThrow();
  // Once: a retry finds it already delegated (or being worked).
  if (state === 'new') await modelWrites('exploration').delegate(work.ref, null, asked);

  return { id: work.key, url: work.url };
}

// The tracker's project the issues of an app's exploration go to, by its
// name or id (#101). Without it, or if the tracker doesn't answer, the
// issue goes without a project: it's never lost over that.
async function projectOfApp(issues: IssuesIntegration, app: string): Promise<string | null> {
  const wanted = activeRepo().linear?.explorationProject?.[app];
  if (!wanted || !issues.planning) return null;

  try {
    const { projects } = await issues.planning();
    const found = projects.find((p) => p.id === wanted || p.name.toLowerCase() === wanted.toLowerCase());
    if (!found) log.info(`exploración ${app}: el tracker no tiene un proyecto «${wanted}», el issue va sin proyecto`);

    return found?.id ?? null;
  } catch (error) {
    log.error(`exploración ${app}: no se pudieron leer los proyectos del tracker, el issue va sin proyecto`, error);

    return null;
  }
}

// A GitHub issue of the repo, as ronin (the connection's account, signed
// when it's the dev's), with its number: the one at the end of its key.
async function createGithubIssue(repo: string, title: string, body: string): Promise<{ number: number; url: string }> {
  const numbered = await numberedIssues(repo);
  const work = await numbered.issues.createAs({ title, body: signedAs(numbered.issues.actor, body), project: numbered.project }, null);
  const number = Number(/(\d+)$/.exec(work.key)?.[1]);
  if (numbered.ref(number).id !== work.ref.id) throw new Error(`exploración: ${work.key} no tiene un número en ${repo}`);

  return { number, url: work.url };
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
    const { issues, ref } = await issueByNumber(activeRepo().productRepo);
    const issue = ref(id);
    if ((await issues.get(issue)).status === 'closed') return false;

    await commentOnNumber(id, comment);
    return issues.close(issue, 'not_planned', null);
  }

  const { ref } = await workOf(id);
  const writes = modelWrites('exploration');
  await writes.comment(ref, comment);
  await writes.close(ref, 'discarded', null);
  return true;
}

async function commentOnNumber(id: number, body: string): Promise<void> {
  const { issues, ref } = await issueByNumber(activeRepo().productRepo);

  await issues.comment(ref(id), signedAs(issues.actor, body), `exploration-comment:${randomUUID()}`, { firstTry: true });
}

export async function commentOnExplorationIssue(id: IssueId, body: string): Promise<void> {
  if (typeof id === 'number') return commentOnNumber(id, body);

  await modelWrites('exploration').comment((await workOf(id)).ref, body);
}

export { issueRef };
