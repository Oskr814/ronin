import type { Db } from '@platform/db/db.js';
import { readRepoIssue, repoIssueComments } from '@domains/model/repo-issues.js';
import { modelWrites } from '../model/writes.js';
import type { IssueText } from './types.js';
import type { SpecSession } from './store.js';

const LAST_COMMENTS = 30;

// The issue as the agent reads it before the first message: GitHub's, or
// its tracker's through the model (the agent has no gh here).
export async function issueTextOf(db: Db, session: SpecSession): Promise<IssueText> {
  if (session.issueNumber !== null) {
    const [issue, comments] = await Promise.all([readRepoIssue(session.issueNumber), repoIssueComments(session.issueNumber, LAST_COMMENTS)]);

    return {
      key: `#${session.issueNumber}`,
      url: issue.url,
      title: issue.title,
      body: issue.body,
      comments: comments.map((c) => ({ author: c.author, at: c.createdAt.toISOString(), body: c.body })),
    };
  }

  const ref = await db
    .selectFrom('external_refs')
    .select(['connection_id', 'external_id'])
    .where('entity_type', '=', 'work')
    .where('kind', '=', 'work')
    .where('entity_id', '=', session.workId ?? '')
    .executeTakeFirst();
  if (!ref) throw new Error(`el trabajo de ${session.issueKey} ya no está en el modelo`);
  const { work, comments } = await modelWrites().conversation({ connectionId: ref.connection_id, kind: 'work', id: ref.external_id }, LAST_COMMENTS);

  return {
    key: work.key ?? session.issueKey,
    url: work.url ?? null,
    title: work.title,
    body: work.body,
    comments: comments.map((c) => ({ author: c.author, at: c.createdAt.toISOString(), body: c.body })),
  };
}
