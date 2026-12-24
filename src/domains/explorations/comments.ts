import type { Asker } from '@domains/model/types.js';
import { sameLogin } from '@platform/integrations/contract/login.js';
import { markProcessed } from '@platform/state/processed-comments.js';
import { config } from '@platform/config/config.js';
import { settleTableroMention } from '@platform/commands/mentions.js';
import { EXPLORATION_DIR } from './memory.js';

// The comments on an exploration PR's findings, as the tick reads them:
// which finding a comment is on, who wrote it, whether it was asked from the
// tablero (#446), and when it is done with.

export const FINDING_PATH_RE = new RegExp(`^${EXPLORATION_DIR}/([^/]+)/findings/(F-\\d+)[^/]*\\.md$`);

export const askerOf = (c: { id: number; kind?: string }) => ({ id: c.id, kind: c.kind === 'command' ? ('command' as const) : ('review' as const) });
export const isCommand = (c: { kind?: string }) => c.kind === 'command';

// Who left it (#1371): by their username in ronin when it's from the
// tablero, by their GitHub account when it's a comment there.
export const accountOf = (c: { kind?: string; authorLogin: string }): Asker => (isCommand(c) ? { login: c.authorLogin } : { github: c.authorLogin });
// Done with: marked on GitHub, or its command ended.
export const doneWith = (c: { id: number; kind?: string }, fallback: 'review' | 'issue' = 'review') =>
  isCommand(c) ? settleTableroMention(c) : markProcessed({ id: c.id, kind: fallback });
// Earlier in the conversation: by when for one from the tablero, whose id isn't GitHub's.
export const before = (o: { id: number; createdAt?: string; kind?: string }, c: { id: number; createdAt?: string; kind?: string }) =>
  (isCommand(c) || isCommand(o)) && o.createdAt && c.createdAt ? o.createdAt < c.createdAt : o.id < c.id;

export const isBot = (login: string) => sameLogin(login, config.githubLogin);

export function clean(text: string): string {
  return text.replace(/@(?=\w)/g, '');
}

// "Desarrollar ya" on a finding (#379), as the dashboard writes it: the
// context after it ('' for none), or null for any other comment. Fixed
// words, read by the code: sending a finding to development isn't left to
// how the agent reads a comment.
const DEVELOP_RE = /^\s*desarrollar ya\b[.:]?\s*([\s\S]*)$/i;
export function developRequest(body: string): string | null {
  const match = DEVELOP_RE.exec(body);
  return match ? match[1].trim() : null;
}

// Whether a comment mentions ronin's account. `handle` comes from operator
// config (RONIN_GITHUB_LOGIN), never from a comment, and a GitHub login has
// no regex metacharacters.
export function mentionsHandle(body: string, handle: string): boolean {
  return new RegExp(`\\B@${handle}\\b`, 'i').test(body);
}
