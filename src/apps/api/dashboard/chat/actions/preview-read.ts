import type { Db } from '@platform/db/db.js';
import { can } from '@domains/access/team.js';
import { listCommands, type Command } from '@platform/commands/store.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { itemContext, offeredTo } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { GONE, NO_PERMISSION } from './check.js';

// What the chat knows of the page's preview (`read.preview`, and what
// `preview.up` answers): its link, the one its chip opens, how it is, of
// which app and commit, and since when. Read where the chat may already ask
// for it: who may act on the repo, on a page that offers Levantar la preview.

export const READ_PREVIEW = 'read.preview';

// The commands that are a preview's, newest first: asked, moved to a new commit, taken down.
const KINDS = new Set(['preview', 'preview-update', 'preview-stop']);
const GOING = new Set(['queued', 'running']);

// tone: keep, an answer to the agent.
export const NO_PREVIEW_HERE = 'Esta página no tiene un pull request con preview.';

export type PreviewStatus = 'starting' | 'stopping' | 'preparing' | 'up' | 'paused' | 'failed' | 'down';

export interface PreviewInfo {
  pr: number;
  status: PreviewStatus;
  app?: string;
  // Only while it's up: a paused one keeps its data, not its link.
  url?: string;
  // The commit it's on.
  sha?: string;
  // Up since, or paused since.
  since?: string;
  // Why the last one didn't come up.
  error?: string;
}

type Ctx = NonNullable<Awaited<ReturnType<typeof itemContext>>>;

// The PR whose preview the page shows: the one up, or the page's PR.
const prOf = (ctx: Ctx): number | undefined => ctx.detail.preview?.prNumber ?? (ctx.ref.kind === 'pr' ? ctx.ref.number : ctx.ref.pr);

// As its chip says it (dashboard's previewChip): up first, then what's on its way, then how the last one ended.
export function previewInfo(ctx: Pick<Ctx, 'gh' | 'detail'>, pr: number, commands: Command[]): PreviewInfo {
  const view = ctx.gh?.previews.find((p) => p.prNumber === pr);
  const last = commands.find((c) => KINDS.has(c.kind));
  const app = view?.appName ?? (typeof last?.args.app === 'string' ? last.args.app : undefined);
  const base = { pr, ...(app ? { app } : {}), ...(view?.sha ? { sha: view.sha } : {}) };
  if (view && !view.paused)
    return { ...base, status: view.preparing ? 'preparing' : 'up', url: view.url, ...(view.startedAt ? { since: view.startedAt } : {}) };
  if (last && GOING.has(last.status)) return { ...base, status: last.kind === 'preview-stop' ? 'stopping' : 'starting', since: last.createdAt };
  if (view?.paused) return { ...base, status: 'paused', ...(view.paused.at ? { since: view.paused.at } : {}) };
  if (last?.status === 'failed' && last.kind !== 'preview-stop')
    return { ...base, status: 'failed', ...(last.error ? { error: last.error.slice(0, 600) } : {}) };

  return { ...base, status: 'down' };
}

// The page's preview, for who wrote the message.
export async function readPreview(
  db: Db,
  person: Person,
  row: Pick<ChatAction, 'item' | 'repo'>,
): Promise<{ result: { preview: PreviewInfo } } | { why: string }> {
  if (!can(person.access, row.repo, 'acciones')) return { why: NO_PERMISSION };
  const ctx = await itemContext(person.access, row.item);
  if (!ctx || ctx.entry.productRepo !== row.repo) return { why: GONE };

  const { actions, why } = await offeredTo(ctx, { login: person.session.login, access: person.access });
  if (!actions.some((a) => a.id === 'preview')) return { why: why('preview') };
  const pr = prOf(ctx);
  if (pr === undefined) return { why: NO_PREVIEW_HERE };

  const commands = await listCommands(db, row.repo, [pr]);

  return { result: { preview: previewInfo(ctx, pr, commands) } };
}
