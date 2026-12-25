import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useReducer } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { reread, type ShellActions, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { itemParam } from '../model.js';
import { capabilitiesOfRepo, S } from '@apps/dashboard/src/shell/state.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { pendingOf, type DiffThread, type PendingReview, type PrFile, type SeenThread } from './diff.js';
import { keepShown, takeArrived, watchHead } from './heads.js';

// A PR's "Files changed" (#111), as an item's page reads it: the files with
// their patches and threads, read with ronin's token, and what's only the
// person's (what they marked as viewed, their pending review), read with
// theirs. Read when Archivos is first shown, or when something that carries
// the pending review (the review panel, a decision) asks; again once old while
// Archivos is shown, and after each write. An issue's is its moving PR's.
// A read with another head while Archivos is shown waits for Recargar (#955, heads.ts).

const EVERY_MS = 30_000;

export interface PrFiles {
  pr: number;
  author: string;
  headSha: string;
  files: PrFile[];
  threads: DiffThread[];
  error?: string;
}
// What the repo's code integration lets a person do in Archivos (#970):
// keep a review pending until it's sent, and mark files as viewed. What it
// doesn't say (an older API) is GitHub's: both.
export interface FilesCaps {
  review: boolean;
  viewed: boolean;
}

export function filesCaps(repo: string): FilesCaps {
  const caps = capabilitiesOfRepo(repo);

  return { review: caps.pendingReview !== false, viewed: caps.viewedFiles !== false };
}

export interface FilesRead {
  data: PrFiles;
  viewed: string[];
  review: PendingReview | null;
}

export const filesKey = (key: string) => ['item-files', key];

// What the page shows of Archivos outside of it (its tab's counter, the
// review panel, a decision), and how it asks for it.
export interface FilesView {
  // Read, or why it couldn't be; null while it's being read the first time.
  data: { pr: number; author: string; headSha: string; count: number } | null;
  error: string | null;
  // The person's pending review on GitHub, and its comments.
  review: boolean;
  pending: PendingComment[];
  // Reads it, if it wasn't yet.
  load(): void;
  // Something was written on GitHub: it's read again, and so is the item.
  reread(): Promise<void>;
}

export interface PendingComment {
  path: string;
  subject: string;
  line: number | null;
  // A comment that starts a thread, not a reply.
  isNew: boolean;
  nodeId: string;
  body: string;
}

// The items whose Archivos were asked for: read from then on.
const asked = new Set<string>();

async function read(qc: QueryClient, shell: ShellActions, key: string): Promise<FilesRead> {
  const param = itemParam(key);
  try {
    // What the person marked as viewed and their pending review are theirs, read with their token; without them the diff still shows.
    const [data, mine] = await Promise.all([
      ok(client.api.items[':id'].files.$get({ param })) as Promise<PrFiles>,
      ok(client.api.items[':id'].files.mine.$get({ param })).catch((e) => (e instanceof ApiError && e.status === 401 ? Promise.reject(e) : null)),
    ]);
    const before = qc.getQueryData<FilesRead>(filesKey(key));
    const read: FilesRead = {
      data,
      viewed: mine ? mine.viewed : (before?.viewed ?? []),
      review: mine ? (mine.review as PendingReview | null) : (before?.review ?? null),
    };
    const { shown, fresh } = keepShown(key, before, read);
    // What arrived, for Recargar's list of them.
    if (fresh) void qc.invalidateQueries({ queryKey: ['pr-commits', key] });

    return shown;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) shell.unauthorized(e.message);
    throw e;
  }
}

export function useFiles(key: string, shown: boolean) {
  const shell = useShell();
  const qc = useQueryClient();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  if (shown) asked.add(key);
  const q = useQuery({
    queryKey: filesKey(key),
    queryFn: () => read(qc, shell, key),
    enabled: asked.has(key),
    staleTime: EVERY_MS,
    gcTime: Infinity,
    refetchInterval: shown ? EVERY_MS : false,
  });
  // Shown, a read with another head waits for Recargar, unless it's the
  // opening's of what was read a while ago. Not shown any more, what
  // arrived meanwhile is what it shows next.
  useEffect(() => {
    if (!shown) return;

    watchHead(key, true, Date.now() - (qc.getQueryState(filesKey(key))?.dataUpdatedAt ?? 0) >= EVERY_MS);

    return () => {
      const next = watchHead(key, false);
      if (next) qc.setQueryData(filesKey(key), next);
    };
  }, [qc, key, shown]);
  const files = q.data;
  const view: FilesView = {
    data: files ? { pr: files.data.pr, author: files.data.author, headSha: files.data.headSha, count: files.data.files.length } : null,
    error: q.error ? q.error.message : null,
    review: Boolean(files?.review),
    pending: pendingOf(files?.review ?? null).map(({ t, c }) => ({
      path: t.path,
      subject: t.subject,
      line: t.line,
      isNew: t.isNew,
      nodeId: c.id,
      body: c.body,
    })),
    load() {
      if (asked.has(key)) return;
      asked.add(key);
      redraw();
    },
    reread: () => rereadFiles(qc, shell, key),
  };
  return { q, view };
}

// Recargar (#955): the files with the head that arrived, and its commits.
export function reloadFiles(qc: QueryClient, key: string): void {
  const next = takeArrived(key);
  if (next) qc.setQueryData(filesKey(key), next);
  void qc.invalidateQueries({ queryKey: ['pr-commits', key] });
}

// After writing on GitHub: the files and the item's comments are read again.
export function rereadFiles(qc: QueryClient, shell: ShellActions, key: string): Promise<void> {
  return Promise.all([qc.invalidateQueries({ queryKey: filesKey(key) }), reread(key)]).then(() => {});
}

// A file, and a comment in it, picked in the review panel, or a line of it
// (the chat's links, #1344): shown once Archivos is drawn with its files.
let jump: { key: string; path: string; comment?: string; line?: number } | null = null;
export function goFile(key: string, path: string, at: { comment?: string; line?: number } = {}) {
  // It's a place in the changes: not in a file shown whole (#1146).
  delete S.whole[key];
  jump = { key, path, ...at };
}
export function takeJump(key: string) {
  const to = jump?.key === key ? jump : null;
  if (to) jump = null;
  return to;
}

// A thread as a new issue (#458): its first comment's first line as the
// title, the conversation quoted, and where it came from. A mention in it
// goes in backticks: quoting it shouldn't ping anyone again, nor ask ronin.
export function threadIssue(t: Pick<SeenThread, 'comments' | 'path' | 'line' | 'url'>, w: Words): { title: string; body: string } {
  const quiet = (s: string) => s.replace(/(^|[^\w`])@([A-Za-z0-9][\w-]*)/g, '$1`@$2`');
  const firstLine =
    (t.comments[0]?.body ?? '')
      .split('\n')
      .map((l) =>
        l
          .replace(/[#>*_`]/g, '')
          .replace(/@[\w-]+/g, '')
          .trim(),
      )
      .find(Boolean) ?? '';
  const title = firstLine ? (firstLine.length > 90 ? `${firstLine.slice(0, 89)}…` : firstLine) : `Sobre ${t.path}`;
  const quoted = t.comments
    .map(
      (x) =>
        `> **${x.author || 'alguien'}:**\n${quiet(x.body)
          .split('\n')
          .map((l) => `> ${l}`)
          .join('\n')}`,
    )
    .join('\n>\n');
  const pr = /\/pull\/(\d+)/.exec(t.url)?.[1];
  const where = `\`${t.path}\`${t.line !== null ? ` (línea ${t.line})` : ''}`;
  return { title, body: `${quoted}\n\n---\nSurgió en ${pr ? w.change.ref(pr) : w.change.a}, en [este hilo](${t.comments[0]?.url ?? t.url}) sobre ${where}.` };
}
