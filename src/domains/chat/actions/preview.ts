import { ActionRefused, type ActionInput } from '@platform/actions/catalog.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { execInPreview } from '@domains/previews/preview/exec.js';

// `app.exec` in an item's chat: a command in the stack of the item's
// preview, to read or change its data (turn a feature flag on, fix a
// record). The session runs it itself, in the runner, without a card nor a
// row in `chat_actions`: the preview is disposable. The PR is the one the
// page showed (offered.ts in the API), never one the agent names.

export interface PreviewExec {
  // The PR whose preview it is, as the offer names it: owner/repo#51.
  item: string;
  // Who wrote the message it answers.
  by: string;
  input: ActionInput<'app.exec'>;
}

export async function execOnItem(entry: RepoEntry, { item, by, input }: PreviewExec): Promise<{ exitCode: number; output: string }> {
  const at = item.lastIndexOf('#');
  const pr = Number(item.slice(at + 1));
  // tone: keep, an answer to the agent.
  if (item.slice(0, at) !== entry.productRepo || !Number.isInteger(pr)) throw new ActionRefused('esa preview no es de este repositorio');

  return withActiveRepo(entry, () => execInPreview(pr, by, input));
}
