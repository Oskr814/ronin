import type { Asker } from '@domains/model/types.js';
import type { Comment } from '@platform/commands/comment.js';
import { isTableroMention } from '@platform/commands/mentions.js';

// Who asked, when it was one person: the responsible of the issues they ask
// for (#1371). With several there's no telling whose each one is.
export function onlyAsker(asked: Array<Pick<Comment, 'kind' | 'authorLogin'>>): Asker | undefined {
  const [first, ...rest] = asked;
  if (!first?.authorLogin) return undefined;
  if (rest.some((m) => m.authorLogin !== first.authorLogin || isTableroMention(m) !== isTableroMention(first))) return undefined;

  return isTableroMention(first) ? { login: first.authorLogin } : { github: first.authorLogin };
}
