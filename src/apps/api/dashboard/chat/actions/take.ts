import { CHAT_ACTION_OF, chatActionsFor, isChatAction } from '@platform/actions/catalog/chat.js';
import { getDb, type Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { can } from '@domains/access/team.js';
import { getChatAction, leaveCard, moveChatAction, type ChatAction, type ChatActionCard } from '@domains/chat/actions/store.js';
import { filesContext, itemContext, offeredTo } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { cardOf } from './card.js';
import { aimDelegate, aimPage, delegatedItem } from './delegate.js';
import { unsentChatChanges } from '@domains/review/companion/chat-changes.js';
import { checkChatAction, failureOf, GONE, NO_PERMISSION, personOf, type Checked } from './check.js';
import { isAnalyze, runAnalyze } from './analyze.js';
import { isAskReview, runAskReview } from './ask-review.js';
import { isMark, runMark } from './mark.js';
import { isUndo, runUndo } from './undo.js';
import { isPartChange, partChangeCard, runPartChange } from './part-change.js';
import { isRequestAct, requestCard, requestDone } from './request.js';
import { isPlanChange, isPlanRead, planChangeCard, readPlan, runPlanChange } from './plan-change.js';
import { isVars, varsCard } from './vars.js';
import { READ_PREVIEW, readPreview } from './preview-read.js';
import { runChatAction } from './execute.js';
import { isReadAction, readFor } from './reads.js';
import { allPending, repliesText } from './replies.js';
import { checkIssuesAction, failedWith, isIssuesAction, issuesCard, madeOf, runWorkspaceAction } from './workspace.js';

// What the API does with what a session of the chat asked for (#1081, 3.3):
// it checks it for who wrote the message, refuses what the page doesn't
// offer them, and does the rest at once (#1334): what has a card keeps it,
// as the record of what was done in that person's name. Only what asks the
// person for something (the preview's variables) and new issues, which the
// person reads whole before they're made, wait on their card. Every
// step is conditional (store.ts): taken twice, by the notice and by the
// sweep, it happens once.

const NOT_A_CHAT_ACTION = 'Esa acción no es del chat.';

// tone: keep, an answer to the agent.
const NOTHING_TO_SEND = 'Esta conversación no tiene cambios sin enviar en el pull request: la respuesta puede salir ya, sin after.';

export const HELD_NOTE = 'Sale cuando se envíen los cambios, con su commit. Si se descartan, no sale.';

// What `page.actions` answers: what the session may ask for now, and the
// open threads it may resolve.
async function pageActions(person: Person, row: ChatAction): Promise<{ result: Record<string, unknown> } | { why: string }> {
  if (!can(person.access, row.repo, 'acciones')) return { why: NO_PERMISSION };
  const ctx = await itemContext(person.access, row.item);
  if (!ctx || ctx.entry.productRepo !== row.repo) return { why: GONE };

  const { actions } = await offeredTo(ctx, { login: person.session.login, access: person.access });
  const offered = chatActionsFor(actions.map((a) => a.id)).flatMap((name) => {
    const of = CHAT_ACTION_OF[name];
    const listed = of && actions.find((a) => a.id === of.action);

    if (!listed) return [];

    // What Vincular offers to pick (#1146, 1): the repo's open pull requests that aren't any issue's.
    const prs = listed.prs?.map((p) => ({ pr: p.number, title: p.title, branch: p.branch }));

    return [{ name, label: listed.label, help: listed.help, card: of.card, ...(listed.apps ? { apps: listed.apps } : {}), ...(prs ? { prs } : {}) }];
  });
  const files = actions.some((a) => a.id === 'resolve-thread') ? await filesContext(person.access, row.item) : null;
  const threads = (files?.files.threads ?? [])
    .filter((t) => !t.isResolved)
    .map((t) => ({ thread: t.id, path: t.path, line: t.line, author: t.comments[0]?.author ?? '', text: (t.comments[0]?.body ?? '').slice(0, 300) }));

  return { result: { actions: offered, threads } };
}

async function take(db: Db, asked: ChatAction, wake?: Wake, again = false): Promise<ChatAction | null> {
  const person = await personOf(asked.askedBy);
  // Deciding a person's request (#1467), and writing to them.
  if (isRequestAct(asked)) {
    const made = await requestCard(asked, person);
    if ('why' in made) return moveChatAction(db, asked.id, ['asking'], 'refused', { error: made.why });
    if (made.waits && !again) return leaveCard(db, asked.id, made.card, null);

    return atOnce(db, asked, (running) => requestDone(running, person, wake), { card: made.card });
  }
  // What it reads elsewhere stays in the conversation's repo.
  const onPage = isReadAction(asked.name) ? asked : await aimPage(db, asked, person);
  if (!onPage) return null;
  let row = onPage;

  if (row.name === 'page.actions') {
    const read = await pageActions(person, row);

    return 'why' in read
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: read.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { result: read.result });
  }
  // The page's preview: its link and how it is, where Levantar la preview is offered.
  if (row.name === READ_PREVIEW) {
    const read = await readPreview(db, person, row);

    return 'why' in read
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: read.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { result: read.result });
  }
  // Another item or repository (#959): read with what the person sees, at once.
  if (isReadAction(row.name)) {
    const read = await readFor(person, row);

    return 'why' in read
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: read.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { result: read.result });
  }

  const of = isChatAction(row.name) ? CHAT_ACTION_OF[row.name] : null;
  if (!of || of.action !== row.action) return moveChatAction(db, row.id, ['asking'], 'refused', { error: NOT_A_CHAT_ACTION });
  // An issue the workspace's chat delegates: from here on, that issue's.
  const aimed = await aimDelegate(db, row, person);
  if (!aimed) return null;
  if ('why' in aimed) return moveChatAction(db, row.id, ['asking'], 'refused', { error: aimed.why });
  row = aimed.row;

  // The workspace's (#1083): Hoy's list, not an item's; and a new issue from an item's chat (#1086).
  if (isIssuesAction(row)) {
    const checked = await checkIssuesAction(row, person, db);
    if (!checked.ok) return moveChatAction(db, row.id, ['asking'], 'refused', { error: checked.why });
    // New issues wait for the person to read them whole, but on Volver a intentar: that click is theirs.
    const card = of.card ? await issuesCard(db, checked, madeOf(row.input.made)) : null;
    if (card && !again) return leaveCard(db, row.id, card, null);

    return atOnce(db, row, (running) => runWorkspaceAction(person, running, checked, wake), card ? { card } : {});
  }

  // A review asked of someone (#1146).
  if (isAskReview(row)) {
    const asked = await runAskReview(row, person);

    return 'why' in asked
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { decidedBy: row.askedBy, result: asked.result });
  }

  // Analizar este PR (#1149): no button of the page offers it.
  if (isAnalyze(row)) {
    const analyzed = await runAnalyze(db, row, person);

    return 'why' in analyzed
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: analyzed.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { decidedBy: row.askedBy, result: analyzed.result });
  }

  // What holds up an answer, marked on the code (#1149, part 5).
  if (isMark(row)) {
    const marked = await runMark(db, row, person);

    return 'why' in marked
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: marked.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { decidedBy: row.askedBy, result: marked.result });
  }

  // The last change not sent yet, undone (#1146).
  if (isUndo(row)) {
    const undone = await runUndo(db, row, person);

    return 'why' in undone
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: undone.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { decidedBy: row.askedBy, result: undone.result });
  }

  // The variables its preview lacks (#1162): a card with a field for each.
  if (isVars(row)) {
    const asked = await varsCard(row, person);

    return 'why' in asked ? moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why }) : leaveCard(db, row.id, asked.card, null);
  }

  // A change asked from a part that merged, made in the one in progress (#1209).
  if (isPartChange(row)) {
    const asked = await partChangeCard(row, person);
    if ('why' in asked) return moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why });

    return atOnce(db, row, own(runPartChange, person), { card: asked.card });
  }

  // The parts of the work's plan (#1241): read, or changed.
  if (isPlanRead(row)) {
    const read = await readPlan(row, person);

    return 'why' in read
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: read.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { result: read.result });
  }
  if (isPlanChange(row)) {
    const asked = await planChangeCard(row, person);
    if ('why' in asked) return moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why });

    return atOnce(db, row, own(runPlanChange, person), { card: asked.card, headSha: asked.mark });
  }

  const checked = await checkChatAction(row, person);
  if (!checked.ok) return moveChatAction(db, row.id, ['asking'], 'refused', { error: checked.why });

  // An answer about what this conversation changed waits for it to be sent (#1080).
  if (checked.replies && row.input.after === 'send' && typeof row.input.commit !== 'string') return hold(db, row, checked);

  // Answers that all go into the person's pending review need no card: nothing goes out until they send it (#1080).
  const kept = of.card && !(checked.replies && allPending(checked.replies));
  const item = kept ? delegatedItem(row, checked.ctx.detail) : undefined;
  const card = kept
    ? await cardOf(db, row, {
        repo: row.repo,
        ref: checked.ctx.ref,
        pr: checked.pr,
        listed: checked.listed,
        ...(checked.replies ? { text: { label: 'Respuestas', value: repliesText(checked.replies.replies) } } : {}),
        ...(checked.comment ? { on: { issue: checked.comment.on === 'issue', number: checked.comment.number } } : {}),
        ...(item ? { item } : {}),
        ...(checked.runsWith ? { runsWith: checked.runsWith } : {}),
      })
    : undefined;

  // At once, with its card if it has one: what it did, and whole what went out in the person's name.
  return atOnce(
    db,
    row,
    async (running) => {
      const done = await runChatAction(person, running, { wake, ...(checked.app ? { app: checked.app } : {}) });
      if (row.name !== 'preview.up') return done;

      // What read.preview says, once asked: on its way, or up already with its link.
      const read = await readPreview(db, person, row).catch(() => null);

      return read && 'result' in read ? { ...done, ...read.result } : done;
    },
    card ? { card, headSha: checked.headSha } : {},
  );
}

// Held, with a card without a button that says when it goes, and the
// changes it waits for: releaseHeld (held.ts) lets it go with the commit
// sent, or cancels it if they were discarded.
async function hold(db: Db, row: ChatAction, checked: Extract<Checked, { ok: true }>): Promise<ChatAction | null> {
  const pr = checked.pr;
  const changes = pr === undefined ? [] : await unsentChatChanges(db, row.conversationId, row.repo, pr);
  if (pr === undefined || !changes.length) return moveChatAction(db, row.id, ['asking'], 'refused', { error: NOTHING_TO_SEND });

  const card = await cardOf(db, row, {
    repo: row.repo,
    ref: checked.ctx.ref,
    pr,
    listed: checked.listed,
    text: { label: 'Respuestas', value: repliesText(checked.replies!.replies) },
  });

  return moveChatAction(db, row.id, ['asking'], 'held', { card: { ...card, notes: [HELD_NOTE] }, result: { pr, changes } });
}

// One that isn't in the page's list: what it checks as it runs, and why it couldn't be done.
const own = (run: typeof runPartChange, person: Person) => async (running: ChatAction) => {
  const made = await run(running, person);
  if ('why' in made) throw new DomainError(made.why, { status: 409 });

  return made.result;
};

// `kept`: its card, which stays in the conversation as what was done.
async function atOnce(
  db: Db,
  row: ChatAction,
  run: (running: ChatAction) => Promise<Record<string, unknown>>,
  kept: { card?: ChatActionCard; headSha?: string | null } = {},
): Promise<ChatAction | null> {
  const running = await moveChatAction(db, row.id, ['asking'], 'running', { decidedBy: row.askedBy, ...kept });
  if (!running) return null;
  try {
    return await moveChatAction(db, row.id, ['running'], 'done', { result: await run(running) });
  } catch (error) {
    return moveChatAction(db, row.id, ['running'], 'failed', failedWith(error, `${row.name} ${row.id}`));
  }
}

// Takes it if it's still `asking`: what it came to, or null when it wasn't there to take.
// `again`: asked with Volver a intentar, so what waits for a click is done at once.
export async function takeChatAction(id: string, { wake, again = false }: { wake?: Wake; again?: boolean } = {}): Promise<ChatAction | null> {
  const db = getDb();
  const row = await getChatAction(db, id);
  if (!row || row.status !== 'asking') return null;

  try {
    return await take(db, row, wake, again);
  } catch (error) {
    return moveChatAction(db, id, ['asking'], 'failed', { error: failureOf(error, `${row.name} ${row.id}`) });
  }
}
