import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { askChatAction, getChatAction, moveChatAction, type ChatAction } from '@domains/chat/actions/store.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { seen } from '../viewed.js';
import { checkChatAction } from './check.js';
import { runChatAction } from './execute.js';
import { takeChatAction } from './take.js';
import { isPartChange, runPartChange } from './part-change.js';
import { isRequestAct, runRequestAct } from './request.js';
import { isPlanChange, PLAN_MOVED, planMoved, runPlanChange } from './plan-change.js';
import { isVars, varsGiven } from './vars.js';
import { checkIssuesAction, failedWith, isIssuesAction, retriedIssuesInput, runWorkspaceAction } from './workspace.js';
import { chatActionView, type ChatActionView } from './view.js';

// What the person does on a card (#1081, 3.3): try again one that failed or
// went stale, cancel an answer held for the changes, or give the variables a
// preview asks for, or confirm the new issues ronin wrote. The rest of what
// the chat asks for is done at once (#1334): a card of it still pending was
// left before that, and is confirmed as it was. Only who
// asked for it, since it goes in their name (doubt 4).

export interface Answered {
  status: 200 | 409;
  view: ChatActionView;
  error?: string;
}

const NOT_THERE = 'Esa tarjeta no existe.';
const NOT_YOURS = 'Solo quien la pidió puede confirmarla o cancelarla.';
const NOT_PENDING = 'Esa tarjeta ya no espera una respuesta.';
const MOVED = 'Llegaron commits nuevos desde que se pidió: no se hizo nada.';

// The card, for who may see its conversation; theirs, to act on it.
async function cardFor(person: Person, id: string): Promise<ChatAction> {
  const row = await getChatAction(getDb(), id);
  const visible = row?.card && (await seen({ access: person.access, login: person.session.login }, row.conversationId));
  if (!row || !visible) throw new DomainError(NOT_THERE, { status: 404 });
  if (row.askedBy !== person.session.login) throw new DomainError(NOT_YOURS, { status: 403 });

  return row;
}

function answered(row: ChatAction, login: string, error?: string): Answered {
  return { status: error ? 409 : 200, view: chatActionView(row, login), ...(error ? { error } : {}) };
}

// As it is now: someone else's click got there first.
async function asItIs(id: string, login: string, error: string): Promise<Answered> {
  const row = await getChatAction(getDb(), id);
  if (!row) throw new DomainError(NOT_THERE, { status: 404 });

  return answered(row, login, error);
}

// `other`: with the card's second button.
export async function confirmChatAction(person: Person, id: string, wake?: Wake, other = false): Promise<Answered> {
  const db = getDb();
  const login = person.session.login;
  const row = await cardFor(person, id);
  if (row.status !== 'pending') return answered(row, login, NOT_PENDING);

  // Its values went to the preview before this: here, that they did (#1162).
  if (isVars(row)) {
    const asked = await varsGiven(row, person);
    if ('why' in asked) return answered(row, login, asked.why);

    const saved = await moveChatAction(db, id, ['pending'], 'done', { decidedBy: login, result: { given: asked.given } });

    return saved ? answered(saved, login) : asItIs(id, login, NOT_PENDING);
  }

  // How a person's request is done (#1467), or the message to them.
  if (isRequestAct(row)) return confirmOwn(person, row, (running) => runRequestAct(running, person, wake), other ? row.card?.other?.input : undefined);
  // The person's message in the part in progress (#1209).
  if (isPartChange(row)) return confirmOwn(person, row, runPartChange);
  // A part of the plan (#1241).
  if (isPlanChange(row)) return confirmOwn(person, row, runPlanChange);

  // Again, as for the page's buttons: the permission, the list, and the commit it was asked on.
  const checked = isIssuesAction(row) ? await checkIssuesAction(row, person, db) : await checkChatAction(row, person);
  const why = !checked.ok ? checked.why : checked.headSha !== row.headSha ? MOVED : null;
  if (why) {
    const stale = await moveChatAction(db, id, ['pending'], 'stale', { decidedBy: login, error: why });

    return stale ? answered(stale, login, why) : asItIs(id, login, NOT_PENDING);
  }

  const running = await moveChatAction(db, id, ['pending'], 'running', { decidedBy: login });
  if (!running) return asItIs(id, login, NOT_PENDING);

  try {
    const result =
      'ctx' in checked
        ? await runChatAction(person, running, { wake, ...(checked.app ? { app: checked.app } : {}) })
        : await runWorkspaceAction(person, running, checked, wake);
    const done = await moveChatAction(db, id, ['running'], 'done', { result });

    return done ? answered(done, login) : asItIs(id, login, NOT_PENDING);
  } catch (error) {
    // Failed, the card says why and offers to try again.
    const failed = await moveChatAction(db, id, ['running'], 'failed', failedWith(error, `confirmar ${id}`));

    return failed ? answered(failed, login) : asItIs(id, login, NOT_PENDING);
  }
}

// One that isn't in the page's list: what it checks, it checks as it runs.
async function confirmOwn(person: Person, row: ChatAction, run: typeof runPartChange, choice?: Record<string, unknown>): Promise<Answered> {
  const db = getDb();
  const login = person.session.login;
  const running = await moveChatAction(db, row.id, ['pending'], 'running', { decidedBy: login, ...(choice ? { input: { ...row.input, ...choice } } : {}) });
  if (!running) return asItIs(row.id, login, NOT_PENDING);

  try {
    const done = await run(running, person);
    const ended =
      'why' in done
        ? await moveChatAction(db, row.id, ['running'], 'stale', { error: done.why })
        : await moveChatAction(db, row.id, ['running'], 'done', { result: done.result });

    return ended ? answered(ended, login, 'why' in done ? done.why : undefined) : asItIs(row.id, login, NOT_PENDING);
  } catch (error) {
    const failed = await moveChatAction(db, row.id, ['running'], 'failed', failedWith(error, `confirmar ${row.id}`));

    return failed ? answered(failed, login) : asItIs(row.id, login, NOT_PENDING);
  }
}

export async function cancelChatAction(person: Person, id: string): Promise<Answered> {
  const login = person.session.login;
  const row = await cardFor(person, id);
  // An answer held for the changes too (#1080): it won't go out when they're sent.
  const open = row.status === 'pending' || row.status === 'held';
  const cancelled = open ? await moveChatAction(getDb(), id, ['pending', 'held'], 'cancelled', { decidedBy: login }) : null;

  return cancelled ? answered(cancelled, login) : asItIs(id, login, NOT_PENDING);
}

// Again, with every check made again, and done at once: the click is theirs (#1334).
export async function retryChatAction(person: Person, id: string, wake?: Wake): Promise<Answered> {
  const db = getDb();
  const login = person.session.login;
  const row = await cardFor(person, id);
  if (row.status !== 'failed' && row.status !== 'stale') return answered(row, login, 'Solo se vuelve a intentar lo que falló o quedó sin efecto.');
  // Done at once, its number could be another part by now (#1241).
  if (isPlanChange(row) && (await planMoved(row))) return answered(row, login, PLAN_MOVED);

  const again = await askChatAction(db, {
    conversationId: row.conversationId,
    messageN: row.messageN,
    repo: row.repo,
    item: row.item,
    name: row.name,
    action: row.action,
    // «Crear N issues» goes on from what it made (#959).
    input: row.action === 'new-issue' ? retriedIssuesInput(row) : row.input,
    askedBy: row.askedBy,
    // A spec's (#1086) goes after the same answer of ronin's.
    spec: row.spec,
  });
  const taken = (await takeChatAction(again.id, { wake, again: true })) ?? (await getChatAction(db, again.id));
  if (!taken) throw new DomainError(NOT_THERE, { status: 404 });
  if (taken.status === 'refused') return answered(taken, login, taken.error ?? NOT_PENDING);

  return answered(taken, login);
}
