import type { ChatAction } from '@domains/chat/actions/store.js';
import { decideFor, filesActionFor, itemActionFor, type Person } from '@apps/api/dashboard/items/service/acts.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { runReplies } from './replies.js';

// What a chat action runs (#1081, 2.1): the same as the page's button, with
// what the page would send, as the person who asked for it.

const str = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

// `app`: the one the page would pick when ronin names none.
async function run(person: Person, row: ChatAction, wake?: Wake, app?: string): Promise<unknown> {
  const { item, input } = row;
  const headSha = row.headSha ?? undefined;
  const appOf = str(input.app) ?? app;

  switch (row.action) {
    // Aprobar does what the button does: with ronin's PRs, it asks for the merge too.
    case 'approve':
    case 'approve-spec':
      return decideFor(person, item, { decision: 'approve', ...(headSha ? { headSha } : {}) }, wake);
    case 'merge':
      return decideFor(person, item, { decision: 'merge', ...(headSha ? { headSha } : {}) }, wake);
    // Its issue stays open (#1081, doubt 5).
    case 'close-pr':
      return decideFor(person, item, { decision: 'close', closeIssue: false, ...(str(input.reason) ? { text: input.reason } : {}) }, wake);
    case 'request-changes':
      return filesActionFor(person, item, { action: 'submit', event: 'REQUEST_CHANGES', text: input.body, ...(headSha ? { commitId: headSha } : {}) }, wake);
    case 'resolve-thread':
      return filesActionFor(person, item, { action: 'resolve', threadId: input.thread, resolved: true }, wake);
    case 'reply-comment':
      return runReplies(person, row, wake);
    case 'preview':
    case 'preview-stop':
      return itemActionFor(person, item, { action: row.action, ...(appOf ? { app: appOf } : {}) }, wake);
    case 'assign':
      return itemActionFor(person, item, { action: 'assign', ...(str(input.text) ? { text: input.text } : {}) }, wake);
    default:
      throw new Error(`chat: no se sabe hacer "${row.action}"`);
  }
}

// What it came to, small: the row keeps it.
export async function runChatAction(person: Person, row: ChatAction, { wake, app }: { wake?: Wake; app?: string } = {}): Promise<Record<string, unknown>> {
  const done = await run(person, row, wake, app);
  const url = (done as { url?: unknown } | null)?.url;

  return typeof url === 'string' && url ? { url } : {};
}
