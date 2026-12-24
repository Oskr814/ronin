import { can } from '@domains/access/team.js';
import type { Access } from '@domains/access/types.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { workOfItems } from '@domains/chat/parts.js';
import { changePlan, edited, planMark, planOf, refusedChange, type Plan, type PlanChange } from '@domains/model/plan-parts.js';
import { modelWrites } from '@domains/model/writes.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { itemRef } from '@apps/api/dashboard/items/service.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { publishQuietly } from '@platform/events/bus.js';
import { notifyChange } from '@platform/events/changes.js';
import { GONE, NO_PERMISSION } from './check.js';

// The parts of a plan already made, changed from the chat (#1241): ronin
// does it at once (#1334), with a card of the part as it is now: the model
// changes and the tracker follows (domains/model/plan-parts.ts). It's for the
// plan it was asked on: on one that moved, its numbers may be other parts'.

const KINDS: Record<string, PlanChange['kind']> = { 'plan-edit-part': 'edit', 'plan-add-part': 'add', 'plan-remove-part': 'remove' };

export const PLAN_READ = 'plan-read';

// What a conversation about a work with a plan offers, besides the page's.
export const PLAN_ACTIONS = [...Object.keys(KINDS), PLAN_READ];

export const isPlanChange = (row: Pick<ChatAction, 'action'>) => Object.hasOwn(KINDS, row.action);

export const isPlanRead = (row: Pick<ChatAction, 'action'>) => row.action === PLAN_READ;

export const PLAN_MOVED = 'El plan cambió desde que se pidió: no se hizo nada. Pídelo otra vez en el chat.';
const NO_PLAN = 'Este trabajo no tiene un plan con partes.';

// The plan of the work an item is of: its issue, a part's, or one of its pull requests.
export async function planOfItem(repo: string, item: string): Promise<Plan | null> {
  const db = getDb();
  const work = await workOfItems(db, repo, [item]);

  return work ? planOf(db, work.id) : null;
}

async function planFor(
  row: ChatAction,
  person: Person,
): Promise<{ plan: Plan; entry: NonNullable<Awaited<ReturnType<typeof itemRef>>>['entry'] } | { why: string }> {
  if (!can(person.access, row.repo, 'acciones')) return { why: NO_PERMISSION };
  const found = await seenItem(person.access, row);
  if (!found) return { why: GONE };
  const plan = await planOfItem(row.repo, row.item);

  return plan ? { plan, entry: found.entry } : { why: NO_PLAN };
}

async function seenItem(access: Access, row: ChatAction) {
  const found = await itemRef(access, row.item);

  return found?.entry.productRepo === row.repo ? found : null;
}

// What `read.plan` answers.
export async function readPlan(row: ChatAction, person: Person): Promise<{ result: Record<string, unknown> } | { why: string }> {
  const found = await planFor(row, person);
  if ('why' in found) return found;
  const { parts, closed } = found.plan;

  return {
    result: {
      ...(closed ? { closed } : {}),
      parts: parts.map((p) => ({ part: p.position, title: p.title, body: p.body, dependsOn: p.dependsOn, covers: p.covers, canChange: !closed && !p.started })),
    },
  };
}

// As the catalog's schema left it (catalog/chat/plan.ts).
const changeOf = (row: ChatAction) => ({ ...row.input, kind: KINDS[row.action] }) as PlanChange;

const needsText = (dependsOn: number[]) =>
  dependsOn.length ? `Depende de ${dependsOn.length === 1 ? 'la parte' : 'las partes'} ${dependsOn.join(', ')}.` : 'No depende de otra parte.';

const asItWouldBe = (part: { title: string; body: string | null; dependsOn: number[]; covers?: string[] }) =>
  [
    part.title,
    ...(part.body ? [part.body] : []),
    needsText(part.dependsOn),
    ...(part.covers?.length ? [`Cubre ${part.covers.join(', ')} del spec.`] : []),
  ].join('\n\n');

const renumbered = (moved: number, [one, many]: [string, string]) =>
  moved === 0 ? [] : [moved === 1 ? `La parte que sigue ${one} un número.` : `Las ${moved} partes que siguen ${many} un número.`];

function cardFor(plan: Plan, change: PlanChange): ChatActionCard {
  if (change.kind === 'add') {
    const at = change.at ?? plan.parts.length + 1;

    return {
      title: `Agregar la parte ${at}: ${change.title}`,
      button: 'Agregar la parte',
      text: { label: 'La parte nueva', value: asItWouldBe(change) },
      notes: renumbered(plan.parts.length - at + 1, ['sube', 'suben']),
    };
  }

  const part = plan.parts.find((p) => p.position === change.part)!;
  if (change.kind === 'edit')
    return {
      title: `Cambiar la parte ${part.position}: ${part.title}`,
      button: 'Cambiar la parte',
      text: { label: 'Cómo queda', value: asItWouldBe(edited(part, change)) },
      notes: [],
    };

  return {
    title: `Quitar la parte ${part.position}: ${part.title}`,
    button: 'Quitar la parte',
    notes: ['Si tiene un issue en el tracker, se cierra sin hacerse.', ...renumbered(plan.parts.length - part.position, ['baja', 'bajan'])],
  };
}

// The card, and the plan it was asked on: what the row keeps where others keep the commit.
export async function planChangeCard(row: ChatAction, person: Person): Promise<{ card: ChatActionCard; mark: string } | { why: string }> {
  const found = await planFor(row, person);
  if ('why' in found) return found;
  const change = changeOf(row);
  const why = refusedChange(found.plan, change);

  return why ? { why } : { card: cardFor(found.plan, change), mark: planMark(found.plan) };
}

// Whether trying it again would be on another plan than the one it was asked on.
export async function planMoved(row: ChatAction): Promise<boolean> {
  const plan = await planOfItem(row.repo, row.item);

  return !plan || planMark(plan) !== row.headSha;
}

export async function runPlanChange(row: ChatAction, person: Person): Promise<{ result: Record<string, unknown> } | { why: string }> {
  const found = await planFor(row, person);
  if ('why' in found) return found;
  if (planMark(found.plan) !== row.headSha) return { why: PLAN_MOVED };

  try {
    await withActiveRepo(found.entry, () => changePlan(modelWrites('dashboard'), found.plan, changeOf(row), person.session.login));
  } catch (error) {
    // The rules again, on the plan as it was when it got there.
    if (error instanceof DomainError) return { why: error.message };
    throw error;
  }
  // The list of parts, in every page that shows it.
  notifyChange({ type: 'github', repo: row.repo, wait: true });
  publishQuietly(getDb(), { type: 'page', repo: row.repo, list: true });

  return { result: {} };
}
