import type { Db } from '@platform/db/db.js';
import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { isWorkspaceItem } from '@platform/actions/catalog/chat.js';
import { can } from '@domains/access/team.js';
import { itemContext } from '@apps/api/dashboard/items/service.js';
import { install } from '@platform/config/reach.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { repoVocabularies } from '@platform/integrations/registry/repo-vocabulary.js';
import type { Term } from '@platform/integrations/registry/vocabulary.js';
import { repoApps } from '@domains/runtime/manifest.js';
import { otherTracker } from '@domains/model/tracker-work.js';
import type { ChatAction, ChatActionCard } from '@domains/chat/actions/store.js';
import { createIssueFor, type CreatedIssue } from '@apps/api/dashboard/items/create-issue.js';
import { NewIssueError, parseNewIssue } from '@apps/api/dashboard/items/new-issue.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { askSpec } from '@apps/api/dashboard/spec/ask.js';
import { attentionFor } from '../attention.js';
import { workspaceActionsOf, workspaceIdOf, workspaceRepos } from '../workspace.js';
import { failureOf, GONE, NO_PERMISSION } from './check.js';

// What the workspace's chat asks for (#1083), checked against Hoy's list
// for who wrote the message: issues created as Nuevo issue does, each in
// its repo, with its spec when ronin interviewed for one or its spike when
// asked for (#1146); and what needs
// someone, read with their access.

export interface PlannedIssue {
  entry: RepoEntry;
  title: string;
  body: string;
  spec: boolean;
  // A spike asked when creating it, as Nuevo issue's «Pedir un /spike» (#1146).
  spike: boolean;
  app?: string;
  // The spec's first message: what the interview said. A spike's: what to look into.
  start?: string;
  // The tracker's type (#1260): the one asked for, or the default one,
  // shown on the card when the tracker has more than one. `asked`: the
  // person said it, and it goes with the issue.
  type?: { id: string; name: string; asked: boolean };
}

export type WorkspaceChecked = { ok: true; headSha: null; repos: string[]; issues: PlannedIssue[] } | { ok: false; why: string };

const NOT_OFFERED = 'Aquí no se ofrece eso.';
const NO_ISSUES = 'Falta el issue que se crea.';
const SPEC_OR_SPIKE = 'se pide un spec o un spike, no los dos.';

interface AskedIssue {
  title: string;
  body: string;
  repo?: string;
  spec?: boolean;
  spike?: boolean;
  app?: string;
  start?: string;
  type?: string;
}

// What's asked of ronin once it's created: as Nuevo issue's `after`.
const afterOf = (issue: Pick<PlannedIssue, 'spec' | 'spike'>) => (issue.spec ? 'spec' : issue.spike ? 'spike' : 'none');

// Without case or accents: «historia» is JIRA's «Historia».
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();

// The type the chat asked for, by name, among the tracker's (#1260); the
// default when none was asked and there's a choice.
async function typeOf(asked: AskedIssue, repo: string): Promise<PlannedIssue['type'] | string> {
  const tracker = await otherTracker(repo);
  const types = (await tracker?.issues.workTypes?.()) ?? [];
  if (!asked.type) {
    const fallback = types.length > 1 ? types.find((t) => t.default) : undefined;

    return fallback ? { id: fallback.id, name: fallback.name, asked: false } : undefined;
  }
  if (!types.length) return `«${asked.title}»: en ${repo} los issues no tienen tipo; pídelo sin \`type\`.`;

  const found = types.find((t) => plain(t.name) === plain(asked.type!) || t.id === asked.type);
  if (!found) return `«${asked.title}»: no hay un tipo «${asked.type}»; los que hay: ${types.map((t) => t.name).join(', ')}.`;

  return { id: found.id, name: found.name, asked: true };
}

async function planned(asked: AskedIssue, entries: RepoEntry[], may: string[]): Promise<PlannedIssue | string> {
  const repo = asked.repo ?? (may.length === 1 ? may[0] : undefined);
  if (!repo) return `Falta el repositorio de «${asked.title}»: uno de ${may.join(', ')}.`;
  const entry = entries.find((e) => e.productRepo === repo);
  if (!entry || !may.includes(repo)) return `En ${repo} no se crean issues desde aquí: uno de ${may.join(', ')}.`;

  if (asked.spec && asked.spike) return `«${asked.title}»: ${SPEC_OR_SPIKE}`;

  // As Nuevo issue checks it, with its apps for a spec or a spike. A repo
  // with no manifest yet has none, and they go without one. Nuevo issue's
  // rules say where a spike isn't asked: in personal mode, or with the
  // workspace's issues in another tracker.
  const after = afterOf({ spec: Boolean(asked.spec), spike: Boolean(asked.spike) });
  const apps = after !== 'none' ? await repoApps(entry) : [];
  const app = apps.length ? (asked.app ?? (apps.length === 1 ? apps[0] : undefined)) : undefined;
  try {
    parseNewIssue({ title: asked.title, body: asked.body, after, app }, apps, {
      personal: install().takes === 'delegated',
      tracker: Boolean(await otherTracker(repo)),
    });
  } catch (error) {
    if (error instanceof NewIssueError) return `«${asked.title}»: ${error.message}`;
    throw error;
  }

  const type = await typeOf(asked, repo);
  if (typeof type === 'string') return type;

  return {
    entry,
    title: asked.title,
    body: asked.body,
    spec: Boolean(asked.spec),
    spike: Boolean(asked.spike),
    ...(app ? { app } : {}),
    ...(asked.start ? { start: asked.start } : {}),
    ...(type ? { type } : {}),
  };
}

export async function checkWorkspaceAction(row: ChatAction, person: Person, db: Db = getDb()): Promise<WorkspaceChecked> {
  const workspace = workspaceIdOf(row.item);
  const listed = (await workspaceActionsOf(db, workspace, person.access)).find((a) => a.id === row.action);
  if (!listed) return { ok: false, why: NOT_OFFERED };
  if (row.action !== 'new-issue') return { ok: true, headSha: null, repos: [], issues: [] };

  if (!(row.input.issues as unknown[] | undefined)?.length) return { ok: false, why: NO_ISSUES };

  const entries = await workspaceRepos(db, workspace, person.access);
  const issues: PlannedIssue[] = [];
  for (const asked of (row.input.issues ?? []) as AskedIssue[]) {
    const one = await planned(asked, entries, listed.repos ?? []);
    if (typeof one === 'string') return { ok: false, why: one };
    issues.push(one);
  }

  return { ok: true, headSha: null, repos: listed.repos ?? [], issues };
}

// Where it comes from, as the «+» over that page says it: «Sale de #27.».
async function comesFrom(db: Db, ctx: NonNullable<Awaited<ReturnType<typeof itemContext>>>): Promise<string> {
  if (ctx.ref.kind === 'work') return `Sale de ${ctx.ref.key}.`;
  const words = (await repoVocabularies(db, [ctx.entry.productRepo]))[ctx.entry.productRepo]!;
  const prefix = ctx.ref.kind === 'pr' ? words.change.prefix : (words.issue.numbered ?? words.issue.prefix);

  return `Sale de ${prefix}${ctx.ref.number}.`;
}

// An item's chat (#1086): «hazle un spec a…» proposes the same card as the
// workspace's, in the item's repo, as the «+» does over that page; the
// issue is a new one, and this chat stays this item's.
async function checkItemIssue(row: ChatAction, person: Person, db: Db): Promise<WorkspaceChecked> {
  if (!can(person.access, row.repo, 'acciones')) return { ok: false, why: NO_PERMISSION };
  const ctx = await itemContext(person.access, row.item);
  if (!ctx || ctx.entry.productRepo !== row.repo) return { ok: false, why: GONE };

  if (!(row.input.issues as unknown[] | undefined)?.length) return { ok: false, why: NO_ISSUES };

  const from = await comesFrom(db, ctx);
  const issues: PlannedIssue[] = [];
  for (const asked of (row.input.issues ?? []) as AskedIssue[]) {
    const body = asked.body.trimStart().startsWith('Sale de ') ? asked.body : `${from}\n\n${asked.body}`.trimEnd();
    const one = await planned({ ...asked, body, repo: asked.repo ?? row.repo }, [ctx.entry], [row.repo]);
    if (typeof one === 'string') return { ok: false, why: one };
    issues.push(one);
  }

  return { ok: true, headSha: null, repos: [row.repo], issues };
}

// What goes through here rather than the item's list: the workspace's, and
// a new issue asked from an item's chat.
export const isIssuesAction = (row: Pick<ChatAction, 'item' | 'action'>) => isWorkspaceItem(row.item) || row.action === 'new-issue';

export async function checkIssuesAction(row: ChatAction, person: Person, db: Db = getDb()): Promise<WorkspaceChecked> {
  return isWorkspaceItem(row.item) ? checkWorkspaceAction(row, person, db) : checkItemIssue(row, person, db);
}

// The workspace's word for them, when all its repos share it.
async function termOf(db: Db, issues: PlannedIssue[]): Promise<Term> {
  const repos = [...new Set(issues.map((i) => i.entry.productRepo))];
  const words = await repoVocabularies(db, repos);
  const terms = repos.map((repo) => words[repo]!.issue);

  return terms.every((t) => t.one === terms[0]!.one) ? terms[0]! : { one: 'issue', many: 'issues', article: 'el', prefix: '#' };
}

// «Crear 3 issues»: each one whole, with its repo when there's a choice. A
// retry's (#959) has only what's left, and says what was made already.
export async function issuesCard(db: Db, checked: Extract<WorkspaceChecked, { ok: true }>, made: Made[] = []): Promise<ChatActionCard> {
  const done = new Set(made.map((m) => m.index));
  const left = checked.issues.filter((_, i) => !done.has(i));
  const card = await plannedCard(db, checked.repos, left.length ? left : checked.issues);
  if (!made.length) return card;

  const already = `Ya se crearon: ${made.map((m) => `${m.ref} «${m.title}»`).join(', ')}. No se crean otra vez.`;

  return { ...card, notes: [already, ...card.notes] };
}

async function plannedCard(db: Db, repos: string[], issues: PlannedIssue[]): Promise<ChatActionCard> {
  const term = await termOf(db, issues);
  const where = repos.length > 1;
  const value = issues
    .map((issue, i) => {
      const tags = [...(issue.type ? [issue.type.name] : []), ...(where ? [issue.entry.productRepo] : [])].map((t) => ` · ${t}`).join('');

      return [`**${issues.length > 1 ? `${i + 1}. ` : ''}${issue.title}**${tags}`, issue.body].join('\n\n');
    })
    .join('\n\n---\n\n');
  const asks = issues.flatMap((i) => {
    const inApp = i.app ? ` en ${i.app}` : '';
    if (i.spec) return [`Al crear «${i.title}», ronin empieza su spec${inApp}.`];
    if (i.spike) return [`Al crear «${i.title}», ronin lo investiga${inApp} en solo lectura y agrega una sección de contexto al issue.`];

    return [];
  });

  return {
    title: issues.length === 1 ? `Crear ${term.article} ${term.one}` : `Crear ${issues.length} ${term.many}`,
    button: 'Crear',
    text: { label: issues.length === 1 ? 'Título y descripción' : 'Títulos y descripciones', value },
    notes: ['Se crean a tu nombre.', ...asks],
  };
}

// One made: `index`, its place on the card; `spec`, whether its spec started.
export interface Made {
  index: number;
  id: string;
  ref: string;
  title: string;
  url: string;
  spec?: boolean;
}

const refOf = (created: CreatedIssue) => (created.number !== undefined ? `#${created.number}` : (created.key ?? created.id));

// What a card made before failing: the card's failed result keeps it, and
// a retry carries it on (#959).
export class IssuesFailed extends DomainError {
  constructor(
    message: string,
    readonly made: Made[],
  ) {
    super(message, { status: 409 });
  }
}

// How a card that failed is kept: why, and what it made before (#959).
export function failedWith(error: unknown, label: string): { error: string; result?: Record<string, unknown> } {
  const made = error instanceof IssuesFailed ? error.made : [];

  return { error: failureOf(error, label), ...(made.length ? { result: { created: made } } : {}) };
}

export function madeOf(value: unknown): Made[] {
  if (!Array.isArray(value)) return [];

  return value.filter((m): m is Made => typeof m?.index === 'number' && typeof m?.id === 'string' && typeof m?.ref === 'string');
}

// What a retry of «Crear N issues» asks with (#959): what was made already,
// so it isn't made again; the key each issue goes by in a tracker, the same
// as the first try's; and since when to look on GitHub for one made by a
// try that failed after making it.
export function retriedIssuesInput(row: ChatAction): Record<string, unknown> {
  const made = new Map([...madeOf(row.input.made), ...madeOf(row.result?.created)].map((m) => [m.index, m]));

  return {
    ...row.input,
    made: [...made.values()].sort((a, b) => a.index - b.index),
    creationKey: typeof row.input.creationKey === 'string' ? row.input.creationKey : row.id,
    since: typeof row.input.since === 'string' ? row.input.since : row.createdAt,
  };
}

// The tracker's key for one of a card's issues: the same on every retry.
const keyOf = (row: ChatAction, index: number) =>
  `chat-${String(typeof row.input.creationKey === 'string' ? row.input.creationKey : row.id)
    .replace(/[^A-Za-z0-9-]/g, '')
    .slice(0, 48)}-${index}`;

async function startSpec(person: Person, issue: PlannedIssue, id: string): Promise<void> {
  const who = { login: person.session.login, access: person.access };
  await askSpec(getDb(), who, { item: id, ...(issue.start ? { text: issue.start } : {}), app: issue.app ?? null }).catch((error) => {
    // Already there: a try before started it.
    if (error instanceof DomainError && error.status === 409) return;
    throw error;
  });
}

// One by one, as Nuevo issue. What was made stays if one fails: the card
// fails with it in its result, and Volver a intentar makes only what's left.
async function createIssues(person: Person, row: ChatAction, issues: PlannedIssue[], wake?: Wake): Promise<Record<string, unknown>> {
  const before = new Map(madeOf(row.input.made).map((m) => [m.index, m]));
  const since = typeof row.input.since === 'string' ? new Date(row.input.since) : undefined;
  const made: Made[] = [];
  for (const [index, issue] of issues.entries()) {
    let one = before.get(index);
    try {
      if (!one) {
        const raw = {
          title: issue.title,
          body: issue.body,
          after: afterOf(issue),
          key: keyOf(row, index),
          ...(issue.app ? { app: issue.app } : {}),
          // The spike's focus goes with its command; a spec's, as its first message.
          ...(issue.spike && issue.start ? { instruction: issue.start } : {}),
          ...(issue.type?.asked ? { type: issue.type.id } : {}),
        };
        const created = await createIssueFor(person.session, issue.entry, raw, wake, since);
        one = { index, id: created.id, ref: refOf(created), title: issue.title, url: created.url };
      }
      made.push(one);
      if (issue.spec && !one.spec) {
        await startSpec(person, issue, one.id);
        made[made.length - 1] = { ...one, spec: true };
      }
    } catch (error) {
      const what = one ? `empezar el spec de «${issue.title}»` : `crear «${issue.title}»`;

      throw new IssuesFailed(`No se pudo ${what}: ${failureOf(error, what)}`, made);
    }
  }

  return { created: made };
}

export async function runWorkspaceAction(person: Person, row: ChatAction, checked: WorkspaceChecked, wake?: Wake): Promise<Record<string, unknown>> {
  if (!checked.ok) throw new Error(checked.why);
  if (row.action === 'new-issue') return createIssues(person, row, checked.issues, wake);
  if (row.action === 'attention') {
    const repos = (await workspaceRepos(getDb(), workspaceIdOf(row.item), person.access)).map((e) => e.productRepo);

    return { attention: await attentionFor(person.access, person.session.login, repos) };
  }

  throw new Error(`chat: no se sabe hacer "${row.action}" en el workspace`);
}
