import { sameIdentity, type IdentityRef } from '@platform/integrations/contract/common.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { ChangeDiscussion } from '@platform/integrations/contract/code-review.js';
import { visibleMarkdown } from '@platform/integrations/contract/change-body.js';
import { isRonin, reviewCode } from './code.js';
import type { GeneralComment } from './types.js';

export type { GeneralComment };

// What fix-findings takes besides the threads (#1080): the PR's general
// comments and the text of its reviews, which have no thread to fix in.
// Someone else's, never ronin's own nor the PR author's (their answers), nor
// a command or what was asked from the tablero (it comes as asked). The
// latest ones, cropped: the agent reads them as untrusted text.

const MAX = 10;
const MAX_BODY = 2_000;

const cropped = (text: string) => (text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}\n[…recortado]` : text);

export function generalComments(
  code: Pick<CodeIntegration, 'actor'>,
  talk: Pick<ChangeDiscussion, 'comments' | 'reviews'>,
  { author, skip = [] }: { author: IdentityRef | null; skip?: Array<string | number> },
): GeneralComment[] {
  const skipped = new Set(skip.map(String));
  const others = (who: IdentityRef | null) => Boolean(who) && !isRonin(code, who) && !(author && sameIdentity(who, author));
  const comments = talk.comments
    .filter((c) => others(c.author) && !skipped.has(c.ref.id) && !c.body.trim().startsWith('/'))
    .map((c) => ({
      at: c.createdAt,
      said: { kind: 'issue' as const, id: c.ref.id, author: c.author?.login ?? '', body: visibleMarkdown(c.body), url: c.url },
    }));
  const reviews = talk.reviews
    .filter((r) => others(r.author) && visibleMarkdown(r.body))
    .map((r) => ({ at: r.at, said: { kind: 'review-body' as const, id: r.ref.id, author: r.author?.login ?? '', body: visibleMarkdown(r.body), url: r.url } }));

  return [...comments, ...reviews]
    .filter((c) => c.said.body)
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(-MAX)
    .map(({ said }) => ({ ...said, body: cropped(said.body) }));
}

// On ronin's own PR: someone else's, which is anyone's but ronin's.
export async function ownPrGeneralComments(prNumber: number, skip: Array<string | number>): Promise<GeneralComment[]> {
  const repo = await reviewCode();

  return generalComments(repo.code, await repo.code.discussion(repo.change(prNumber)), { author: null, skip });
}
