import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { activeRepo } from '@platform/agents/repo-context.js';

// Where the chat keeps its things (#1079). In the runner, next to the
// repo's other checkouts: the clone of a conversation without a branch, and
// the home of each person's session in it (the agent's config, which a later
// process resumes, and the attachments it reads). In ronin's data, what
// people attached. None is a ronin-<id>-<rest> directory, which the tick's
// sweep would take for an orphaned worktree.

const PREFIX = 'chat-';
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const CLONE = new RegExp(`^${PREFIX}(${UUID})$`);
const HOME = new RegExp(`^${PREFIX}(${UUID})-[0-9a-f]{12}\\.home$`);

export const cloneDirFor = (conversation: string) => join(activeRepo().worktreeBasePath, `${PREFIX}${conversation}`);

// Never the login itself: it would go in the agent's paths.
export const homeDirFor = (conversation: string, login: string) =>
  join(activeRepo().worktreeBasePath, `${PREFIX}${conversation}-${createHash('sha256').update(login).digest('hex').slice(0, 12)}.home`);

// The conversation a directory is of, by its name.
export const conversationOfClone = (name: string): string | null => CLONE.exec(name)?.[1] ?? null;
export const conversationOfHome = (name: string): string | null => HOME.exec(name)?.[1] ?? null;

export const filesDirFor = (conversation: string) => join(config.chatAttachmentsDir, conversation);
