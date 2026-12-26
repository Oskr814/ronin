import type { Db } from '@platform/db/db.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import type { ExternalChange } from '@platform/integrations/contract/code.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';
import { openChangeOfBranch } from '@domains/model/open-changes.js';
import { activeCode } from '@domains/model/repo-code.js';
import { readRepoIssue, repoIssueComments } from '@domains/model/repo-issues.js';
import { workByKey } from '@domains/model/tracker-work.js';
import { modelWrites } from '@domains/model/writes.js';
import type { About, ChangeText, Conversation, ItemText } from './types.js';

// What an item's conversation is about (#1079), as its agent reads it when
// its context starts: it has neither gh nor git. Its issue with its last
// comments, and its change with its diff. What can't be read is left out:
// the person gets an answer all the same.

const LAST_COMMENTS = 30;

export async function aboutOf(db: Db, conversation: Conversation, branch: string | null): Promise<About> {
  const rows = await db
    .selectFrom('conversation_items')
    .select(['item', 'kind'])
    .where('conversation_id', '=', conversation.id)
    .orderBy('created_at')
    .execute();
  const items = await Promise.all(rows.filter((r) => r.kind === 'issue').map((r) => attempt(r.item, () => issueText(db, r.item))));
  const change = await attempt(branch ?? 'su cambio', () =>
    changeText(
      db,
      rows.filter((r) => r.kind === 'change').map((r) => r.item),
      branch,
    ),
  );

  const request = rows.find((r) => r.kind === 'request')?.item;

  return { items: items.filter((i): i is ItemText => i !== null), change, ...(request ? { request } : {}) };
}

async function attempt<T>(what: string, read: () => Promise<T | null>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    log.error(`chat: no se pudo leer ${what}`, error);
    return null;
  }
}

const numberOf = (item: string): number | null => {
  const match = /^(.+)#(\d+)$/.exec(item);

  return match && match[1]!.toLowerCase() === activeRepo().productRepo.toLowerCase() ? Number(match[2]) : null;
};

async function issueText(db: Db, item: string): Promise<ItemText | null> {
  const number = numberOf(item);
  if (number !== null) {
    const [issue, comments] = await Promise.all([readRepoIssue(number), repoIssueComments(number, LAST_COMMENTS)]);

    return { key: `#${number}`, title: issue.title, body: issue.body, url: issue.url, comments: comments.map(said) };
  }

  // Another tracker's, by the key people call it: <workspace>/ENG-12.
  const work = await workByKey(db, activeRepo().productRepo, item.slice(item.indexOf('/') + 1));
  if (!work) return null;
  const { work: issue, comments } = await modelWrites().conversation(work.ref, LAST_COMMENTS);

  return { key: issue.key ?? item, title: issue.title, body: issue.body, url: issue.url ?? null, comments: comments.map(said) };
}

const said = (c: { author: string | null; createdAt: Date; body: string }) => ({ author: c.author, at: c.createdAt.toISOString(), body: c.body });

// Its open branch's change; without one, the last of its items that is a change.
async function changeText(db: Db, items: string[], branch: string | null): Promise<ChangeText | null> {
  const repo = await activeCode();
  const number = items.flatMap((item) => numberOf(item) ?? []).at(-1) ?? null;
  const change: ExternalChange | null =
    (branch !== null ? await openOf(db, repo, branch) : null) ?? (number !== null ? await repo.code.getChange(repo.change(number)) : null);
  if (!change) return null;
  const { files } = await repo.code.changeFiles(repo.change(change.number));

  return { key: `#${change.number}`, title: change.title, body: change.body, fromFork: change.fromFork, files };
}

// The branch's open change: by the number the base has, and looked for in
// the integration only when it has none, or that one isn't open any more.
async function openOf(db: Db, repo: RepoCode, branch: string): Promise<ExternalChange | null> {
  const known = await openChangeOfBranch(repo.project.repo, branch, db);
  const change = known !== null ? await repo.code.getChange(repo.change(known)) : null;
  if (change?.state === 'open') return change;

  const listed = await repo.code.listChanges(repo.project, { branch, state: 'open', first: 5 });

  return listed.find((c) => !c.fromFork) ?? null;
}
