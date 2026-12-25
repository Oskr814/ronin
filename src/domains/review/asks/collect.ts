import type { Db } from '@platform/db/db.js';
import { visibleMarkdown } from '@platform/integrations/contract/change-body.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { ChangeDiscussion } from '@platform/integrations/contract/code-review.js';
import type { IdentityRef } from '@platform/integrations/contract/common.js';
import { isRonin, reviewCode } from '../code.js';
import type { Ask } from './types.js';

// Everything people asked to change on a PR, wherever they did: the changes
// asked in ronin, the ones asked before those existed (`adjust`), and what
// they wrote on the PR itself. A change never sent (it found nothing to do,
// failed or was discarded) didn't change the PR, so it isn't one.

const MAX_ASKS = 40;
const MAX_TEXT = 1_500;

type Dated = Ask & { at: Date };

const cropped = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)} […]` : text);

// An order to ronin (`/preview`, `@ronin /fix-findings`), not something about the change.
const isOrder = (text: string) => /^(@[\w-]+\s+)?\/[a-z]/i.test(text);

export function asksInDiscussion(code: Pick<CodeIntegration, 'actor'>, talk: ChangeDiscussion): Dated[] {
  const person = (who: IdentityRef | null) => Boolean(who) && !isRonin(code, who) && !who?.login?.endsWith('[bot]');
  const said: Array<{ author: IdentityRef | null; body: string; at: Date; where?: string }> = [
    ...talk.threads.flatMap(({ path, line, originalLine, comments: [first] }) => {
      const at = line ?? originalLine;

      return first ? [{ author: first.author, body: first.body, at: first.createdAt, where: at ? `${path}:${at}` : path }] : [];
    }),
    ...talk.comments.map((c) => ({ author: c.author, body: c.body, at: c.createdAt })),
    // An approval's words are its reason, not a request.
    ...talk.reviews.filter((r) => r.state !== 'approved').map((r) => ({ author: r.author, body: r.body, at: r.at })),
  ];

  return said
    .filter((s) => person(s.author))
    .map(({ body, at, where }) => ({ text: visibleMarkdown(body), at, ...(where ? { where } : {}) }))
    .filter((s) => s.text && !isOrder(s.text));
}

async function askedInRonin(db: Db, repo: string, pr: number): Promise<Dated[]> {
  const [changes, adjusts] = await Promise.all([
    db
      .selectFrom('pr_changes')
      .select(['request', 'path', 'line_from', 'page', 'subject', 'asked_at'])
      .where('repo', '=', repo)
      .where('pr', '=', pr)
      .where('status', '=', 'sent')
      .execute(),
    db
      .selectFrom('commands')
      .select(['args', 'created_at'])
      .where('repo', '=', repo)
      .where('number', '=', pr)
      .where('kind', '=', 'adjust')
      .where('status', '=', 'done')
      .execute(),
  ]);

  return [
    ...changes.map((c) => {
      const where = c.path ? (c.line_from ? `${c.path}:${c.line_from}` : c.path) : c.page;

      return { text: c.request, at: c.asked_at, ...(where ? { where } : {}), ...(c.subject ? { done: c.subject } : {}) };
    }),
    ...adjusts.flatMap((a) => {
      const text = (a.args as { text?: unknown } | null)?.text;

      return typeof text === 'string' && text.trim() ? [{ text, at: a.created_at }] : [];
    }),
  ];
}

// The oldest first: what repeats another comes after it.
export async function asksOf(db: Db, repo: string, pr: number): Promise<Ask[]> {
  const { code, change } = await reviewCode();
  const [inRonin, talk] = await Promise.all([askedInRonin(db, repo, pr), code.discussion(change(pr))]);

  return [...inRonin, ...asksInDiscussion(code, talk)]
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(0, MAX_ASKS)
    .map(({ at: _, ...ask }) => ({ ...ask, text: cropped(ask.text) }));
}
