import { getDb } from '@platform/db/db.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { askSpec } from '@apps/api/dashboard/spec/ask.js';
import { approveSpec, localSpecOfItem } from '@apps/api/dashboard/spec/approve.js';
import { commentFor, decideFor, filesActionFor, itemActionFor, type Person } from '@apps/api/dashboard/items/service/acts.js';
import type { AskedRun } from '@apps/api/dashboard/items/actions/run-choice.js';
import { editFor } from '@apps/api/dashboard/items/service/edit.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { runReplies } from './replies.js';

// What a chat action runs (#1081, 2.1): the same as the page's button, with
// what the page would send, as the person who asked for it.

const str = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

const editOf = ({ title, body }: Record<string, unknown>) => ({ ...(str(title) ? { title: str(title) } : {}), ...(str(body) ? { body: str(body) } : {}) });

// `app`: the one the page would pick when ronin names none.
async function run(person: Person, row: ChatAction, wake?: Wake, app?: string): Promise<unknown> {
  const { item, input } = row;
  const headSha = row.headSha ?? undefined;
  const appOf = str(input.app) ?? app;

  switch (row.action) {
    // Aprobar does what the button does: with ronin's PRs, it asks for the merge too.
    case 'approve':
      return decideFor(person, item, { decision: 'approve', ...(headSha ? { headSha } : {}) }, wake);
    // A spec has no pull request (#1141): approved in ronin.
    case 'approve-spec': {
      const db = getDb();
      const local = await localSpecOfItem(db, person.access, item);
      if (!local) throw new Error('chat: el spec ya no está en conversación');

      return approveSpec(db, { login: person.session.login, access: person.access }, local);
    }
    case 'merge':
      return decideFor(person, item, { decision: 'merge', ...(headSha ? { headSha } : {}) }, wake);
    // Its issue stays open (#1081, doubt 5).
    case 'close-pr':
      return decideFor(person, item, { decision: 'close', closeIssue: false, ...(str(input.reason) ? { text: input.reason } : {}) }, wake);
    case 'to-draft':
      return decideFor(person, item, { decision: 'draft' }, wake);
    case 'to-ready':
      return decideFor(person, item, { decision: 'ready' }, wake);
    case 'edit-pr':
    case 'edit-issue':
      return editFor(person, item, row.action === 'edit-pr' ? 'pr' : 'issue', editOf(input));
    case 'request-changes':
      return filesActionFor(person, item, { action: 'submit', event: 'REQUEST_CHANGES', text: input.body, ...(headSha ? { commitId: headSha } : {}) }, wake);
    case 'resolve-thread':
      return filesActionFor(person, item, { action: 'resolve', threadId: input.thread, resolved: true }, wake);
    case 'reply-comment':
      return runReplies(person, row, wake);
    // As the box under the conversation sends it (#959).
    case 'comment':
      return commentFor(person, item, input.on, input.body);
    // Levantar with what to prepare, as the page's dialog sends it (#1082).
    case 'preview':
      return itemActionFor(
        person,
        item,
        {
          action: 'preview',
          ...(appOf ? { app: appOf } : {}),
          ...(str(input.text) ? { text: input.text } : {}),
          ...(input.fresh === true ? { fresh: true } : {}),
        },
        wake,
      );
    case 'preview-stop':
      return itemActionFor(person, item, { action: row.action, ...(appOf ? { app: appOf } : {}) }, wake);
    case 'assign':
      return itemActionFor(
        person,
        item,
        {
          action: 'assign',
          ...(str(input.repo) ? { repo: str(input.repo) } : {}),
          ...(str(input.text) ? { text: input.text } : {}),
          ...(str(input.base) ? { base: str(input.base) } : {}),
          ...(input.run ? { run: input.run as AskedRun } : {}),
        },
        wake,
      );
    // A blocked work (#1085): Destrabar, with the person's answer as the
    // questions' box sends it, or without one to try again.
    case 'unblock':
      return itemActionFor(person, item, { action: 'unblock', ...(str(input.answer) ? { text: input.answer } : {}) }, wake);
    case 'retry-writes':
    case 'rerun-checks':
    // The rest of the page's buttons (#1146, 1), as each one sends it.
    case 'resolve-conflicts':
    case 'auto-merge-on':
    case 'auto-merge-off':
    case 'internal-review':
    case 'resume-work':
      return itemActionFor(person, item, { action: row.action }, wake);
    case 'pause-work':
    case 'cancel-run':
    case 'finish-work':
    case 'discard-work':
    case 'close-issue':
      return itemActionFor(person, item, { action: row.action, ...(str(input.reason) ? { text: input.reason } : {}) }, wake);
    case 'spike':
    case 'prototype':
    case 'explore':
      return itemActionFor(person, item, { action: row.action, ...(appOf ? { app: appOf } : {}), ...(str(input.text) ? { text: input.text } : {}) }, wake);
    case 'link-pr':
      return itemActionFor(person, item, { action: 'link-pr', pr: Number(input.pr) }, wake);
    // Convertir en spec (#1075): as the page's button asks for it, its conversation in the issue.
    case 'spec':
      return specFor(person, item, str(input.text), appOf);
    default:
      throw new Error(`chat: no se sabe hacer "${row.action}"`);
  }
}

async function specFor(person: Person, item: string, text: string | undefined, app: string | undefined): Promise<unknown> {
  await askSpec(getDb(), { login: person.session.login, access: person.access }, { item, ...(text ? { text } : {}), app: app ?? null });

  return {};
}

// What it came to, small: the row keeps it.
export async function runChatAction(person: Person, row: ChatAction, { wake, app }: { wake?: Wake; app?: string } = {}): Promise<Record<string, unknown>> {
  const done = await run(person, row, wake, app);
  const url = (done as { url?: unknown } | null)?.url;

  return typeof url === 'string' && url ? { url } : {};
}
