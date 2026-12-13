import { randomUUID } from 'node:crypto';
import { activeRepo } from '@platform/agents/repo-context.js';
import type { ExternalChange } from '@platform/integrations/contract/code.js';
import { signature, withSignature } from '@platform/integrations/contract/signature.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';

// The pull request a preview shows, read and answered through the active
// repo's code integration (#970), with the connection's credential.

// What a preview reads of its change.
export type PreviewChange = Pick<ExternalChange, 'state' | 'headSha' | 'branch' | 'base' | 'fromFork' | 'title' | 'body'>;

// Lists bring up to this many open changes: a repo with more leaves the
// oldest ones' previews to be taken down as if they were closed.
const OPEN_CHANGES_LIMIT = 300;

export async function readPreviewChange(prNumber: number): Promise<ExternalChange> {
  const repo = await codeOf(activeRepo().productRepo);

  return repo.code.getChange(repo.change(prNumber));
}

// The head commit of each open change of the active repo, by the number
// the previews go by: what decides which previews still have one to show,
// and which ones fell behind it.
export async function openChangeHeads(prNumbers: number[]): Promise<Map<number, string>> {
  const repo = await codeOf(activeRepo().productRepo);
  const open = new Map((await repo.code.listChanges(repo.project, { state: 'open', first: OPEN_CHANGES_LIMIT })).map((c) => [c.ref.id, c.headSha]));
  const heads = new Map<number, string>();
  for (const prNumber of prNumbers) {
    const head = open.get(repo.change(prNumber).id);
    if (head !== undefined) heads.set(prNumber, head);
  }

  return heads;
}

// A comment of ronin's on the change. With an account that doesn't tell
// ronin apart from a person (personal mode), it carries the visible
// signature, as what the outbox sends. Each one is a new comment: a pause
// told twice is two pauses.
export async function commentOnPreviewChange(prNumber: number, body: string): Promise<void> {
  const repo = await codeOf(activeRepo().productRepo);
  const actor = repo.code.actor;
  const login = actor.identity?.login ?? null;
  const text = actor.distinctActor ? body : withSignature(body, signature(login ? { login, name: login } : null));

  await repo.code.comment(repo.change(prNumber), text, `preview:${randomUUID()}`, undefined, { firstTry: true });
}
