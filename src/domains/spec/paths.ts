import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';

// Where a spec's conversation (#772) keeps its things in the runner, by the
// session: its checkout, and next to it a home of the session's (the
// agent's Claude config, which a later process resumes, and the
// attachments it reads). Neither is a ronin-<id>-<rest> directory, which
// the tick's sweep would take for an orphaned worktree.
export const checkoutDirFor = (sessionId: string) => join(activeRepo().worktreeBasePath, `spec-session-${sessionId}`);
export const homeDirFor = (sessionId: string) => join(activeRepo().worktreeBasePath, `spec-session-${sessionId}.home`);

// The agent reads the code and writes the spec: no Bash, no commit, no push.
export const SPEC_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep'];
