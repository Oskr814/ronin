import type { RunScope, ValidAction } from './catalog.js';
import { executeAction, type RunCheckout } from './executors.js';

// A change ronin publishes itself, once it's reviewed (#1220): git.push
// leaves the commit in ronin's repo (stagedRef) and pr.create its title and
// description, and neither goes to the repository. `change` is false while
// there's no commit to open it on. Without `change`, a commit for a pull
// request already published (#1256): only the push waits for the review.
export interface RunStage {
  commit(input: { sha: string; branch: string; lease: string | null }): Promise<void>;
  // Its title and description; only the description, from pr.update-body.
  change?(input: { title?: string; body: string }): Promise<boolean>;
  // The description it has, for pr.update-body: in a run that fixes what
  // the review found on it, before it's published.
  body?(): Promise<string | null>;
  // On a published pull request (#1256): what the run answers there waits
  // for its commit, and goes out once ronin pushes it (replayHeld). At the
  // end of the run, `finish` sends it at once if there was no commit.
  hold?(answer: HeldAnswer): Promise<void>;
  finish?(): Promise<void>;
}

// An answer a run left on its pull request, kept until its commit goes out.
export interface HeldAnswer {
  action: Extract<ValidAction, { name: 'pr.reply' | 'pr.comment' | 'pr.resolve-thread' }>;
  prNumber: number;
  triggers: RunScope['triggers'];
}

// The answers held for a commit (#1256), sent as the run would have, now that it's on the pull request.
export async function replayHeld(held: HeldAnswer[]): Promise<void> {
  for (const h of held) {
    const scope = { prNumber: h.prNumber, triggers: h.triggers } as unknown as RunScope;
    await executeAction(scope, null as unknown as RunCheckout, h.action);
  }
}
