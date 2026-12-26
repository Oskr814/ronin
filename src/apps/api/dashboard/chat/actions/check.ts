import { loadRepos } from '@platform/config/repos.js';
import { DomainError } from '@platform/errors.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { log } from '@platform/logger.js';
import { can, teamAccess } from '@domains/access/team.js';
import { PERM_REFUSAL } from '@domains/access/visible.js';
import type { Access, Session } from '@domains/access/types.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { filesContext, itemContext, offeredTo } from '@apps/api/dashboard/items/service.js';
import { commentOn, type Person } from '@apps/api/dashboard/items/service/acts.js';
import type { ActionView } from '@apps/api/dashboard/items/types.js';
import { checkBase } from '@apps/api/dashboard/items/actions/branches.js';
import { ActionError, READ_ONLY_ISSUE } from '@apps/api/dashboard/items/actions/view.js';
import type { AskedRun } from '@apps/api/dashboard/items/actions/run-choice.js';
import { refusedEdit, type TextEdit } from '@apps/api/dashboard/items/edit-text.js';
import { inItsRepo } from './delegate.js';
import { repliesOf, type Replies } from './replies.js';
import { runAsked } from './run-models.js';

// What a chat action needs to hold before it runs (#1081, 2.2), when the
// API takes it and again when the person confirms it: their permission, the
// page's list for them, and what ronin passed (a thread of this PR, an app
// of the list's).

// The ones that act on the commit the person saw: another one, and the card is stale.
export const ON_COMMIT = new Set(['approve', 'request-changes', 'merge']);

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

export const NO_PERMISSION = sentence(PERM_REFUSAL.acciones);

export const GONE = 'Esa página ya no está, o ya no la ves.';

export const NO_REASON = 'Aquí no lleva un motivo: se hace sin él.';

export const NO_ANSWER = 'Aquí Destrabar no lleva una respuesta: va como comentario en el issue de su tracker. Después se puede pedir volver a intentar.';

// Who wrote the message, as the team has them now: the session's process
// says who, never the agent. Nothing of theirs on GitHub is needed: what
// goes in their name takes their connected account.
export async function personOf(login: string): Promise<Person> {
  return { session: { login, token: '' }, access: await teamAccess({ login }, await loadRepos()) };
}

export const personFrom = (session: Session, access: Access): Person => ({ session, access });

export type Checked =
  | {
      ok: true;
      listed: ActionView;
      actions: ActionView[];
      pr: number | undefined;
      headSha: string | null;
      ctx: NonNullable<Awaited<ReturnType<typeof itemContext>>>;
      // The app it runs on: the one ronin named, or the page's.
      app?: string;
      // Answering comments: each one, and where its answer goes.
      replies?: Replies;
      // A comment (#959): on the issue or the PR, and its number.
      comment?: { on: 'issue' | 'pr'; number: number };
      // What a delegated work runs with, when they chose it (#1137): what its card says.
      runsWith?: string;
    }
  | { ok: false; why: string };

export async function checkChatAction(row: ChatAction, person: Person): Promise<Checked> {
  if (!can(person.access, row.repo, 'acciones')) return { ok: false, why: NO_PERMISSION };
  const page = await itemContext(person.access, row.item);
  const ctx = page && (await inItsRepo(page, row, person));
  if (!ctx) return { ok: false, why: GONE };

  const { actions, why } = await offeredTo(ctx, { login: person.session.login, access: person.access });
  const listed = actions.find((a) => a.id === row.action);
  if (!listed) return { ok: false, why: why(row.action) };

  const pr = ctx.detail.pr?.number;
  const onCommit = ON_COMMIT.has(row.action);
  const needsFiles = onCommit || row.action === 'resolve-thread';
  const files = needsFiles ? await filesContext(person.access, row.item) : null;
  if (needsFiles && !files) return { ok: false, why: GONE };

  if (row.action === 'resolve-thread') {
    const thread = files!.files.threads.find((t) => t.id === row.input.thread);
    if (!thread) return { ok: false, why: 'Esa conversación no es de este pull request.' };
    if (thread.isResolved) return { ok: false, why: 'Esa conversación ya está resuelta.' };
  }

  // An answer goes where the page takes one (#1085): a work of another tracker's Destrabar takes none.
  if (typeof row.input.answer === 'string' && !listed.text) return { ok: false, why: NO_ANSWER };
  // A reason too (#1146, 1): closing a work of another tracker takes none.
  if (typeof row.input.reason === 'string' && row.input.reason && !listed.text && row.action !== 'close-pr') return { ok: false, why: NO_REASON };

  // The branch to start from (#1040), one the repository has: the main one goes as none.
  const base = row.action === 'assign' && typeof row.input.base === 'string' ? await baseOf(ctx.entry, row.input.base) : undefined;
  if (base && 'why' in base) return { ok: false, why: base.why };

  // The agent and level, or model, it runs with (#1137), one its workspace offers.
  const runs = row.action === 'assign' && row.input.run ? await runAsked(row.repo, row.input.run as AskedRun) : undefined;
  if (runs && 'why' in runs) return { ok: false, why: runs.why };

  // One of the repo's open pull requests the page offers to link (#945).
  if (row.action === 'link-pr' && !listed.prs?.some((p) => p.number === row.input.pr))
    return { ok: false, why: 'Ese pull request no se puede vincular aquí: tiene que ser uno abierto del repositorio que no sea de otro issue.' };

  const replies = row.action === 'reply-comment' ? await repliesOf(person, row) : undefined;
  if (replies && 'why' in replies) return { ok: false, why: replies.why };

  const edited = row.action === 'edit-pr' ? ctx.detail.pr : row.action === 'edit-issue' ? ctx.detail.issue : undefined;
  const unedited = edited && refusedEdit(edited.body, row.input as TextEdit);
  if (unedited) return { ok: false, why: unedited };

  const comment = row.action === 'comment' ? commentTarget(row.input.on, ctx) : undefined;
  if (comment && 'why' in comment) return { ok: false, why: comment.why };

  // Unnamed, the one the page would pick, or the only one there is. A spec
  // in a repo with no manifest yet has none to name.
  const named = row.action === 'spec' && !listed.apps ? undefined : row.input.app;
  const app = typeof named === 'string' ? named : (listed.app ?? (listed.apps?.length === 1 ? listed.apps[0] : undefined));
  if (listed.apps && (!app || !listed.apps.includes(app))) return { ok: false, why: `Falta la aplicación: una de ${listed.apps.join(', ')}.` };

  return {
    ok: true,
    listed,
    actions,
    pr,
    headSha: onCommit ? files!.files.headSha : null,
    ctx,
    ...(app ? { app } : {}),
    ...(replies ? { replies } : {}),
    ...(comment ? { comment } : {}),
    ...(runs ? { runsWith: runs.note } : {}),
  };
}

async function baseOf(entry: Parameters<typeof checkBase>[0], name: string): Promise<{ name?: string } | { why: string }> {
  try {
    const base = await checkBase(entry, name);

    return base ? { name: base } : {};
  } catch (error) {
    if (error instanceof ActionError) return { why: error.message };

    throw error;
  }
}

// Where a comment goes, as the box under that conversation would leave it.
function commentTarget(on: unknown, ctx: NonNullable<Awaited<ReturnType<typeof itemContext>>>): { on: 'issue' | 'pr'; number: number } | { why: string } {
  const where = commentOn(on, ctx.ref);
  const doc = where === 'issue' ? ctx.detail.issue : ctx.detail.pr;
  if (doc?.readOnly) return { why: READ_ONLY_ISSUE };

  return doc ? { on: where, number: doc.number } : { why: where === 'issue' ? 'Esta página no tiene un issue.' : 'Esta página no tiene un pull request.' };
}

// What a failure says on the card and to ronin: the reason, when it's one
// the person can act on.
export function failureOf(error: unknown, label: string): string {
  if (error instanceof DomainError || error instanceof IntegrationError) return error.message;

  log.error(`chat: falló ${label}`, error);

  return 'Algo falló de nuestro lado. Se puede volver a intentar.';
}
