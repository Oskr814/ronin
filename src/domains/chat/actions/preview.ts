import { ActionRefused, type ActionInput } from '@platform/actions/catalog.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { execInPreview } from '@domains/previews/preview/exec.js';
import { logsOfPreview } from '@domains/previews/preview/logs.js';
import { restartForChat, type RestartAnswer } from '@domains/previews/preview/restart.js';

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

// What it printed (`preview.logs`, #1146), read where it runs too.
export interface PreviewLogs extends Omit<PreviewExec, 'input'> {
  input: ActionInput<'preview.logs'>;
}

function prOf(entry: RepoEntry, item: string): number {
  const at = item.lastIndexOf('#');
  const pr = Number(item.slice(at + 1));
  // tone: keep, an answer to the agent.
  if (item.slice(0, at) !== entry.productRepo || !Number.isInteger(pr)) throw new ActionRefused('esa preview no es de este repositorio');

  return pr;
}

export async function execOnItem(entry: RepoEntry, { item, by, input }: PreviewExec): Promise<{ exitCode: number; output: string }> {
  const pr = prOf(entry, item);

  return withActiveRepo(entry, () => execInPreview(pr, by, input));
}

export async function logsOnItem(entry: RepoEntry, { item, by, input }: PreviewLogs): Promise<{ log: string }> {
  const pr = prOf(entry, item);

  return withActiveRepo(entry, () => logsOfPreview(pr, by, input));
}

// Started again (`preview.restart`, #1447). `turn`: the message it answers,
// for a call that waits for the restart an earlier one of it began.
export interface PreviewRestart extends Omit<PreviewExec, 'input'> {
  turn: number | null;
}

export async function restartOnItem(entry: RepoEntry, { item, by, turn }: PreviewRestart): Promise<RestartAnswer> {
  const pr = prOf(entry, item);

  return withActiveRepo(entry, () => restartForChat(pr, by, turn));
}
