import { CHAT_ACTION_OF, chatActionsFor, isChatAction } from '@platform/actions/catalog/chat.js';
import { getDb, type Db } from '@platform/db/db.js';
import { can } from '@domains/access/team.js';
import { getChatAction, leaveCard, moveChatAction, type ChatAction } from '@domains/chat/actions/store.js';
import { filesContext, itemContext, offeredTo } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { cardOf } from './card.js';
import { aimDelegate, delegatedItem } from './delegate.js';
import { unsentChatChanges } from '@domains/review/companion/chat-changes.js';
import { checkChatAction, failureOf, GONE, NO_PERMISSION, personOf, type Checked } from './check.js';
import { isAnalyze, runAnalyze } from './analyze.js';
import { isMark, runMark } from './mark.js';
import { isPartChange, partChangeCard } from './part-change.js';
import { isPlanChange, isPlanRead, planChangeCard, readPlan } from './plan-change.js';
import { isVars, varsCard } from './vars.js';
import { READ_PREVIEW, readPreview } from './preview-read.js';
import { runChatAction } from './execute.js';
import { isReadAction, readFor } from './reads.js';
import { allPending, repliesText } from './replies.js';
import { checkIssuesAction, failedWith, isIssuesAction, issuesCard, madeOf, runWorkspaceAction } from './workspace.js';

// What the API does with what a session of the chat asked for (#1081, 3.3):
// it checks it for who wrote the message, refuses what the page doesn't
// offer them, does at once what has no card, and leaves the rest as a card
// for that person. Every step is conditional (store.ts): taken twice, by the
// notice and by the sweep, it happens once.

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

async function take(db: Db, asked: ChatAction, wake?: Wake): Promise<ChatAction | null> {
  let row = asked;
  const person = await personOf(row.askedBy);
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
    if (of.card) return leaveCard(db, row.id, await issuesCard(db, checked, madeOf(row.input.made)), null);

    return atOnce(db, row, () => runWorkspaceAction(person, row, checked, wake));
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

  // The variables its preview lacks (#1162): a card with a field for each.
  if (isVars(row)) {
    const asked = await varsCard(row, person);

    return 'why' in asked ? moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why }) : leaveCard(db, row.id, asked.card, null);
  }

  // A change asked from a part that merged, for the one in progress (#1209).
  if (isPartChange(row)) {
    const asked = await partChangeCard(row, person);

    return 'why' in asked ? moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why }) : leaveCard(db, row.id, asked.card, null);
  }

  // The parts of the work's plan (#1241): read, or changed on a card.
  if (isPlanRead(row)) {
    const read = await readPlan(row, person);

    return 'why' in read
      ? moveChatAction(db, row.id, ['asking'], 'refused', { error: read.why })
      : moveChatAction(db, row.id, ['asking'], 'done', { result: read.result });
  }
  if (isPlanChange(row)) {
    const asked = await planChangeCard(row, person);

    return 'why' in asked ? moveChatAction(db, row.id, ['asking'], 'refused', { error: asked.why }) : leaveCard(db, row.id, asked.card, asked.mark);
  }

  const checked = await checkChatAction(row, person);
  if (!checked.ok) return moveChatAction(db, row.id, ['asking'], 'refused', { error: checked.why });

  // An answer about what this conversation changed waits for it to be sent (#1080).
  if (checked.replies && row.input.after === 'send' && typeof row.input.commit !== 'string') return hold(db, row, checked);

  // Answers that all go into the person's pending review need no card: nothing goes out until they send it (#1080).
  if (of.card && !(checked.replies && allPending(checked.replies))) {
    const item = delegatedItem(row, checked.ctx.detail);
    const card = await cardOf(db, row, {
      repo: row.repo,
      ref: checked.ctx.ref,
      pr: checked.pr,
      listed: checked.listed,
      ...(checked.replies ? { text: { label: 'Respuestas', value: repliesText(checked.replies.replies) } } : {}),
      ...(checked.comment ? { on: { issue: checked.comment.on === 'issue', number: checked.comment.number } } : {}),
      ...(item ? { item } : {}),
    });

    return leaveCard(db, row.id, card, checked.headSha);
  }

  // At once: what has no card can be undone and publishes no text.
  return atOnce(db, row, async (running) => {
    const done = await runChatAction(person, running, { wake, ...(checked.app ? { app: checked.app } : {}) });
    if (row.name !== 'preview.up') return done;

    // What read.preview says, once asked: on its way, or up already with its link.
    const read = await readPreview(db, person, row).catch(() => null);

    return read && 'result' in read ? { ...done, ...read.result } : done;
  });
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

async function atOnce(db: Db, row: ChatAction, run: (running: ChatAction) => Promise<Record<string, unknown>>): Promise<ChatAction | null> {
  const running = await moveChatAction(db, row.id, ['asking'], 'running', { decidedBy: row.askedBy });
  if (!running) return null;
  try {
    return await moveChatAction(db, row.id, ['running'], 'done', { result: await run(running) });
  } catch (error) {
    return moveChatAction(db, row.id, ['running'], 'failed', failedWith(error, `${row.name} ${row.id}`));
  }
}

// Takes it if it's still `asking`: what it came to, or null when it wasn't there to take.
export async function takeChatAction(id: string, { wake }: { wake?: Wake } = {}): Promise<ChatAction | null> {
  const db = getDb();
  const row = await getChatAction(db, id);
  if (!row || row.status !== 'asking') return null;

  try {
    return await take(db, row, wake);
  } catch (error) {
    return moveChatAction(db, id, ['asking'], 'failed', { error: failureOf(error, `${row.name} ${row.id}`) });
  }
}
