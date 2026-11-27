import { SourceSwitch } from './LiveFiles.js';
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import { ApiError, client, ok, type ItemCommand } from '@apps/dashboard/src/api.js';
import { useMarkdown, useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { isMobile } from '@apps/dashboard/src/lib/format.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { landOn } from '@apps/dashboard/src/lib/motion.js';
import { keepView, useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { itemParam, oneOr, type ItemPage } from '../model.js';
import { showCommand } from '../Commands.js';
import { isSpecPr } from '@apps/dashboard/src/lib/item.js';
import { useSpec } from '@apps/dashboard/src/lib/spec.js';
import { CommentCard, CommentMenu, CommentsBar, PrCommentsBar, type MenuAt } from './DraftComments.js';
import { diffLines, startComment, useDraftComments } from '@apps/dashboard/src/lib/draft-comments.js';
import { ReviewPanel, type Review } from '../Review.js';
import { BIG_DIFF_LINES, FILE_STATUS, fileAnchor, linesForSuggestion, pendingOf, SENDING, threadsSeen, type PrFile } from './diff.js';
import { isMarkdown, MdToggle, PrMdView, useMdMode } from './MdView.js';
import { diffRows, DiffTable, FileThread, type Composing, type FilesCtx } from './Diff.js';
import { filesKey, rereadFiles, takeJump, type FilesRead } from './model.js';
import { clickTimer } from '@apps/dashboard/src/lib/click-timing.js';
import { canDo } from '@apps/dashboard/src/shell/state.js';
import {
  lineKey,
  litLines,
  making,
  partId,
  questionComment,
  stopsOf,
  uncoveredLines,
  useAskPresentation,
  usePartActions,
  usePresentation,
  type Presentation,
  type Stop,
} from './presentation.js';
import { PresentButton, StopTalk, TourBanner, TourRail, type PartQa, type TourMode } from './Present.js';

// Comments on their way (#368), numbered for their stand-in ids.
let sendingCount = 0;

// A PR's Archivos (#111): the files on the left, their diffs on the right,
// each review thread under the line it's on. Commenting, replying,
// resolving and "Viewed" are done as whoever is logged in, as in GitHub's
// "Files changed" (POST /files/actions).

// What the page's keys do in Archivos (j/k, v), and whether a comment is
// being written (Escape closes it).
export interface FilesKeys {
  move(step: 1 | -1): void;
  viewed(): void;
  composing(): boolean;
  closeComposer(): void;
  // While ronin presents the PR (#479): ← and → go through it, Esc leaves it.
  presenting(): boolean;
  step(by: 1 | -1): void;
  stopPresenting(): void;
}

// Balloons or the Panel's column, in this browser.
let tourMode: TourMode = 'bubble';
try {
  tourMode = localStorage.getItem('ronin-tour-mode') === 'panel' ? 'panel' : 'bubble';
} catch {
  /* sin storage */
}

// Unified or side by side, in this browser; a phone shows unified.
let mode: 'unified' | 'split' = 'unified';
try {
  mode = localStorage.getItem('ronin-diff-mode') === 'split' ? 'split' : 'unified';
} catch {
  /* sin storage */
}

// The files read whole for "show more lines", by item and path, at the head they were read at.
export interface Content {
  sha?: string;
  lines?: string[];
  loading?: boolean;
  error?: string | null;
}
const contents = new Map<string, Content>();

const TALK = (
  <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true">
    <path d="M1 1.5h9v6H4.5L2 9.8V7.5H1z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
  </svg>
);

export function Files({ v, q, review, keys }: { v: ItemPage; q: UseQueryResult<FilesRead>; review: Review; keys: MutableRefObject<FilesKeys | null> }) {
  const shell = useShell();
  const session = useSession();
  const w = useWords()(v.item.repo);
  const qc = useQueryClient();
  const key = v.item.id;
  // A spec's PR while its conversation goes on: its Markdown takes comments to ronin (#772).
  const spec = useSpec(v.item.id, Boolean(v.item.spec)).data?.session;
  const specOpen = spec && spec.status !== 'closed' && spec.prState === 'open' && canDo(v.item.repo, 'acciones') ? spec.id : null;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [cur, setCur] = useViewState<string | null>(`files:${key}:cur`, null);
  const [fold, setFold] = useViewState<Record<string, boolean>>(`files:${key}:fold`, {});
  const [exp, setExp] = useViewState<Record<string, Record<string, number>>>(`files:${key}:exp`, {});
  const [filter, setFilter] = useViewState(`files:${key}:q`, '');
  const [tree, setTree] = useViewState('files:tree', false);
  const [comp, setComp] = useViewState<Composing | null>(`files:${key}:comp`, null);
  const [busy, setBusy] = useViewState<string[]>(`files:${key}:busy`, []);
  // The presentation (#479): whether it's being walked, where, and the files opened by hand meanwhile.
  const [tour, setTour] = useViewState(`files:${key}:tour`, { on: false, at: 0 });
  const [tourOpen, setTourOpen] = useViewState<Record<string, boolean>>(`files:${key}:tour-open`, {});
  const [asking, setAsking] = useState(false);
  const pq = usePresentation(key, true);
  const askPresentation = useAskPresentation(key);
  const partActions = usePartActions(key, pq.data?.presentation?.headSha);
  // The stop whose questions are open, if any.
  const [qAt, setQAt] = useViewState<number | null>(`files:${key}:tour-q`, null);
  const balloonRef = useRef<HTMLDivElement>(null);
  const cardsRef = useRef<HTMLDivElement>(null);
  const tourAt = useRef<number | null>(null);
  const scrollTo = useRef<{ path: string; comment?: string } | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const focusBox = useRef(false);
  const read = q.data;
  const data = read?.data;
  const viewed = new Set(read?.viewed ?? []);

  // A new head: the files read before are another version.
  for (const [k, c] of contents) if (k.startsWith(`${key}|`) && c.sha && data && c.sha !== data.headSha) contents.delete(k);

  const prow = pq.data?.presentation ?? null;
  const pres: Presentation | null = prow?.status === 'ready' ? prow.data : null;
  const presenting = Boolean(tour.on && pres);
  const stops: Stop[] = pres ? stopsOf(pres) : [];
  const at = Math.min(tour.at, Math.max(0, stops.length - 1));
  const stop = presenting ? stops[at] : null;
  const tourPath = stop && stop.file >= 0 ? pres!.files[stop.file].path : null;
  const stale = Boolean(prow && data && prow.headSha !== data.headSha);
  const isFolded = (file: PrFile) =>
    presenting
      ? file.path !== tourPath && !tourOpen[file.path]
      : (fold[file.path] ?? (viewed.has(file.path) || file.additions + file.deletions > BIG_DIFF_LINES));
  // The file in view as the list scrolls (#504): marked in the tree on the
  // page itself, not by drawing everything again on every file that goes by.
  const inView = useRef<string | null>(null);
  const scrollFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);
  // What the cards call, the same functions on every drawing and always
  // acting with what's true now (#504): a card is drawn again only when
  // something of its own changed, and one left as it was would act with
  // what was true when it was drawn.
  const latest = useRef<Latest | null>(null);
  const calls = useMemo<CardCalls>(() => {
    const now = () => latest.current!;
    return {
      setComp: (c) => now().ctx.setComp(c),
      openComposer: (spot) => now().ctx.openComposer(spot),
      focus: () => now().ctx.focus(),
      send: (how) => now().ctx.send(how),
      askRonin: async () => now().ctx.askRonin?.(),
      resolve: (id, resolved) => now().ctx.resolve(id, resolved),
      deletePending: (id) => now().ctx.deletePending(id),
      showMore: (path, at, more) => now().ctx.showMore(path, at, more),
      suggest: () => now().ctx.suggest(),
      toggle: (file) => now().toggle(file),
      setViewed: (path, on) => now().setViewed(path, on),
    };
  }, []);
  const markInView = (path: string | null) => {
    for (const row of document.querySelectorAll<HTMLElement>('#ftrows .ffile')) row.setAttribute('aria-current', String(row.dataset.path === path));
  };
  const go = (path: string, comment?: string) => {
    inView.current = path;
    setCur(path);
    setTree(false);
    const file = data?.files.find((f) => f.path === path);
    if (file && isFolded(file) && !viewed.has(path)) setFold({ ...fold, [path]: false });
    scrollTo.current = { path, comment };
    redraw();
  };
  const jump = data && takeJump(key);
  if (jump) go(jump.path, jump.comment);
  useLayoutEffect(() => {
    const to = scrollTo.current;
    if (!to) return;
    scrollTo.current = null;
    const file = document.getElementById(fileAnchor(to.path));
    file?.scrollIntoView({ block: 'start' });
    const comment = to.comment ? document.getElementById(`p-${to.comment}`) : null;
    comment?.scrollIntoView({ block: 'center' });
    landOn(comment ?? file);
  });
  // The composer takes the focus when it opens, the end of its text
  // selected, and still showing its start (a suggestion added below what was written).
  useLayoutEffect(() => {
    const el = box.current;
    if (!focusBox.current || !el) return;
    focusBox.current = false;
    const top = el.scrollTop;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollTop = top;
  });
  // The balloon next to the stop's lines (below them on a narrow diff), and
  // the lines brought into view when the stop changes.
  useLayoutEffect(() => {
    const cards = cardsRef.current;
    if (!presenting || !stop || !cards) {
      tourAt.current = null;
      return;
    }
    const card = tourPath ? document.getElementById(fileAnchor(tourPath)) : null;
    const part = stop.part >= 0 ? pres!.files[stop.file].parts[stop.part] : null;
    const row = (n: number) => card?.querySelector<HTMLElement>(`tr[data-k="${lineKey(Boolean(part?.old), n)}"]`) ?? null;
    const anchor = part ? row(part.from) : (card?.querySelector<HTMLElement>(':scope > header') ?? null);
    const b = balloonRef.current;
    const top = cards.getBoundingClientRect().top;
    if (b) {
      const below = cards.clientWidth < 860;
      b.classList.toggle('below', below);
      b.classList.toggle('free', !anchor);
      const end = part && below ? (row(part.to) ?? anchor) : anchor;
      b.style.top = `${anchor ? Math.max(8, (below ? end!.getBoundingClientRect().bottom + 22 : anchor.getBoundingClientRect().top - 14) - top) : 8}px`;
    }
    if (tourAt.current === at) return;
    tourAt.current = at;
    const target = anchor ?? cards;
    const scroller = document.getElementById('fdiffs');
    const smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    if (scroller && scroller.scrollHeight > scroller.clientHeight)
      scroller.scrollTo({
        top: Math.max(0, target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - scroller.clientHeight * 0.22),
        behavior: smooth,
      });
    else target.scrollIntoView({ block: 'center', behavior: smooth });
  });
  // Its questions opened: the whole balloon in view.
  useEffect(() => {
    if (qAt !== null && qAt === tour.at)
      balloonRef.current?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [qAt]);
  useEffect(() => {
    if (!presenting) return;
    const again = () => redraw();
    addEventListener('resize', again);
    return () => removeEventListener('resize', again);
  }, [presenting]);
  // Asked here and done: said once, for the person to start it.
  const wasMaking = useRef(making(prow));
  useEffect(() => {
    const now = making(prow);
    if (wasMaking.current && !now && asking) {
      setAsking(false);
      shell.toast(prow?.status === 'ready' ? 'Lista la presentación: se abre con Presentar.' : `No se pudo presentar: ${prow?.error ?? 'la corrida falló'}`);
    }
    wasMaking.current = now;
  });

  const action = (body: Record<string, unknown>) =>
    ok(client.api.items[':id'].files.actions.$post({ param: itemParam(key), json: body })) as Promise<{ url?: string }>;
  const failed = (e: unknown) => {
    if (e instanceof ApiError && e.status === 401) {
      shell.unauthorized(e.message);
      return true;
    }
    return false;
  };
  const withBusy = async (id: string, run: () => Promise<void>) => {
    setBusy([...busy, id]);
    try {
      await run();
    } finally {
      setBusy(busy.filter((x) => x !== id));
    }
  };

  // What's shown at once of a write to the PR (#368), and undone if GitHub
  // says no: the files as read, changed as the write will leave them.
  const optimistic = async <T,>(change: (read: FilesRead) => FilesRead, run: () => Promise<T>): Promise<T> => {
    const before = qc.getQueryData<FilesRead>(filesKey(key));
    // A read under way would bring them back as they were.
    await qc.cancelQueries({ queryKey: filesKey(key) });
    if (before) qc.setQueryData(filesKey(key), change(before));
    try {
      return await run();
    } catch (e) {
      if (before) qc.setQueryData(filesKey(key), before);
      throw e;
    }
  };
  const withThreads = (read: FilesRead, threads: (all: FilesRead['data']['threads']) => FilesRead['data']['threads']): FilesRead => ({
    ...read,
    data: { ...read.data, threads: threads(read.data.threads) },
  });

  // "Viewed" shows at once and is undone if GitHub says no.
  const setViewed = async (path: string, on: boolean) => {
    if (!read) return;
    const mark = (yes: boolean) =>
      qc.setQueryData<FilesRead>(
        filesKey(key),
        (old) => old && { ...old, viewed: yes ? [...old.viewed.filter((p) => p !== path), path] : old.viewed.filter((p) => p !== path) },
      );
    mark(on);
    const { [path]: _, ...rest } = fold;
    setFold(rest);
    try {
      await action({ action: 'viewed', path, viewed: on });
    } catch (e) {
      if (failed(e)) return;
      mark(!on);
      shell.toast(`No se pudo marcar como visto: ${(e as Error).message}`);
    }
  };

  // A change asked of ronin from a line, a range or a file (#491): straight
  // to it, with where it is, without going through GitHub or the review.
  const askRonin = async () => {
    const c = comp;
    if (!c || c.sending || c.reply || c.edit) return;
    if (!c.text.trim()) return setComp({ ...c, error: 'Falta escribir qué debería cambiar ronin.' });
    setComp({ ...c, sending: 'ronin', error: null });
    const spot = c.subject === 'line' ? { side: c.side, line: c.line, ...(c.startLine ? { startLine: c.startLine } : {}) } : {};
    try {
      const sent = (await ok(
        client.api.items[':id'].decision.$post({
          param: itemParam(key),
          json: { decision: 'adjust-line', text: c.text.trim(), path: c.path, subject: c.subject, ...spot },
        }),
      )) as { url?: string; command?: ItemCommand };
      setComp(null);
      if (sent.command) showCommand(key, sent.command);
      shell.toast(
        sent.command ? 'Se lo pediste a ronin: empieza ahora y responde en el Historial.' : `Listo: se lo pediste a ronin en ${w.change.the}.`,
        sent.url,
      );
    } catch (e) {
      if (!failed(e)) setComp({ ...c, sending: false, error: `No se pudo: ${(e as Error).message}` });
    }
  };

  const openComposer = (spot: Omit<Composing, 'text' | 'preview'> & { text?: string }) => {
    // Re-opening on the same spot keeps what was written.
    const text = comp && !comp.sending && !comp.edit ? comp.text : '';
    setComp({ text, preview: false, ...spot });
    focusBox.current = true;
  };

  // `mode`: now (out at once), review (into the person's pending review, started if needed), edit (a pending one).
  const send = async (how?: 'now' | 'review' | 'edit') => {
    const c = comp;
    if (!c || c.sending || !data) return;
    const m = how ?? (c.edit ? 'edit' : 'review');
    if (!c.text.trim()) return setComp({ ...c, error: 'Falta el texto.' });
    const rev = m === 'review' ? { review: true } : {};
    const body = c.edit
      ? { action: 'pending-edit', commentId: c.edit, text: c.text }
      : c.reply
        ? { action: 'reply', commentId: c.commentId, text: c.text, ...rev }
        : {
            action: 'comment',
            path: c.path,
            commitId: data.headSha,
            subject: c.subject,
            text: c.text,
            ...rev,
            ...(c.subject === 'line' ? { side: c.side, line: c.line, ...(c.startLine ? { startLine: c.startLine } : {}) } : {}),
          };
    const started = m === 'review' && !read?.review;
    const shown = clickTimer('archivos');
    // Out at once (#368): in its thread, or as a thread of its own on its
    // line, as being sent; the composer closes, and comes back with the text
    // if GitHub says no. What goes into the person's own review waits, as before.
    if (m === 'now') {
      setComp(null);
      const n = ++sendingCount;
      const comment = { id: -n, author: session.me, body: c.text, createdAt: new Date().toISOString(), url: '' };
      const add = (all: FilesRead['data']['threads']) =>
        c.reply
          ? all.map((t) => (t.id === c.reply ? { ...t, comments: [...t.comments, comment] } : t))
          : [
              ...all,
              {
                id: `${SENDING}${n}`,
                path: c.path ?? '',
                subject: c.subject ?? 'file',
                side: c.side ?? 'RIGHT',
                line: c.line ?? null,
                startLine: c.startLine ?? null,
                originalLine: c.line ?? null,
                isResolved: false,
                isOutdated: false,
                url: `${SENDING}${n}`,
                comments: [comment],
              },
            ];
      try {
        const posted = await optimistic(
          (r) => withThreads(r, add),
          () => action(body),
        );
        shell.toast(c.reply ? 'Respondiste en el hilo.' : `Comentaste en ${w.change.the}.`, posted?.url);
        shown(rereadFiles(qc, shell, key));
      } catch (e) {
        if (failed(e)) return;
        shell.toast(`No se publicó el comentario: ${(e as Error).message}`);
        setComp({ ...c, sending: false, error: `No se pudo: ${(e as Error).message}` });
      }
      return;
    }
    setComp({ ...c, sending: m, error: null });
    try {
      await action(body);
      setComp(null);
      shell.toast(
        m === 'edit'
          ? 'Guardado en tu revisión.'
          : started
            ? `Empezaste una revisión: nadie la ve hasta que la mandes${v.decidable ? ' con Ajustar' : ''}.`
            : 'Sumado a tu revisión.',
      );
      shown(rereadFiles(qc, shell, key));
    } catch (e) {
      if (failed(e)) return;
      setComp({ ...c, sending: false, error: `No se pudo: ${(e as Error).message}` });
    }
  };

  // Resolved or reopened at once (#368), undone if GitHub says no.
  const resolve = (threadId: string, resolved: boolean) =>
    withBusy(threadId, async () => {
      const shown = clickTimer('archivos');
      try {
        await optimistic(
          (r) => withThreads(r, (all) => all.map((t) => (t.id === threadId ? { ...t, isResolved: resolved } : t))),
          () => action({ action: 'resolve', threadId, resolved }),
        );
        shell.toast(resolved ? 'Conversación resuelta.' : 'Conversación reabierta.');
        shown(rereadFiles(qc, shell, key));
      } catch (e) {
        if (!failed(e)) shell.toast(`No se pudo: ${(e as Error).message}`);
      }
    });
  // Out of the review at once, back if GitHub says no.
  const deletePending = (nodeId: string) =>
    withBusy(nodeId, async () => {
      const drop = (r: FilesRead): FilesRead =>
        r.review
          ? {
              ...r,
              review: {
                ...r.review,
                threads: r.review.threads.map((t) => ({ ...t, comments: t.comments.filter((x) => x.nodeId !== nodeId) })).filter((t) => t.comments.length > 0),
              },
            }
          : r;
      try {
        await optimistic(drop, () => action({ action: 'pending-delete', commentId: nodeId }));
        shell.toast('Borrado de tu revisión.');
        void rereadFiles(qc, shell, key);
      } catch (e) {
        if (!failed(e)) shell.toast(`No se pudo: ${(e as Error).message}`);
      }
    });

  // "Show more lines": the file at the PR's head is read the first time, then
  // each click opens MORE_LINES more.
  const showMore = async (path: string, at: string, more: number) => {
    const opened = { ...exp, [path]: { ...exp[path], [at]: (exp[path]?.[at] ?? 0) + more } };
    setExp(opened);
    const ck = `${key}|${path}`;
    const content = contents.get(ck) ?? {};
    contents.set(ck, content);
    if (content.lines || content.loading) return;
    content.loading = true;
    content.error = null;
    redraw();
    try {
      const got = (await ok(client.api.items[':id'].files.content.$get({ param: itemParam(key), query: { path } }))) as { sha: string; text: string };
      content.sha = got.sha;
      content.lines = got.text.split('\n');
      if (content.lines[content.lines.length - 1] === '') content.lines.pop();
    } catch (e) {
      if (failed(e)) return;
      content.error = (e as Error).message;
      setExp({ ...opened, [path]: { ...opened[path], [at]: opened[path][at] - more } });
    } finally {
      content.loading = false;
    }
    redraw();
  };

  // The walk: each stop's file in view, the others folded unless opened by hand.
  const goStop = (i: number) => {
    setTour({ on: true, at: i });
    const st = stops[i];
    if (st && st.file >= 0) setCur(pres!.files[st.file].path);
  };
  const startTour = () => {
    setTourOpen({});
    tourAt.current = null;
    goStop(tour.on ? at : 0);
  };
  const stopTour = () => setTour({ on: false, at });
  const ask = async (again = false) => {
    setAsking(true);
    try {
      const got = await askPresentation(again);
      if (!making(got)) setAsking(false);
      if (again) setTour({ on: false, at: 0 });
    } catch (e) {
      setAsking(false);
      if (!failed(e)) shell.toast(`No se pudo pedir la presentación: ${(e as Error).message}`);
    }
  };
  const setTourMode = (m: TourMode) => {
    tourMode = m;
    try {
      localStorage.setItem('ronin-tour-mode', m);
    } catch {
      /* sin storage */
    }
    redraw();
  };

  const listed = data?.files ?? [];
  // Presenting, in the walk's order.
  const files = presenting
    ? [...pres!.files.flatMap((f) => listed.filter((x) => x.path === f.path)), ...listed.filter((x) => !pres!.files.some((f) => f.path === x.path))]
    : listed;
  const drawnAt = cur ?? files[0]?.path;
  // Where it is now: scrolled to, or gone to.
  const shown = inView.current ?? drawnAt;
  // The same, when a key is pressed: the list may have scrolled since this was drawn.
  const now = () => inView.current ?? drawnAt;
  // React sets the tree's mark against what it drew last, not against what
  // scrolling left on the page: after each drawing, the mark where it is now.
  useLayoutEffect(() => markInView(now() ?? null));
  keys.current = {
    // j/k: the next file or the one before.
    move(step) {
      if (!files.length) return;
      const i = files.findIndex((f) => f.path === now());
      go(files[Math.max(0, Math.min(files.length - 1, i + step))].path);
    },
    // v: the file in view goes viewed (or back), and the next one not viewed comes up.
    viewed() {
      const at = now();
      if (!files.length || !at) return;
      const on = !viewed.has(at);
      void setViewed(at, on);
      if (on) viewed.add(at);
      const next = on && files.find((f) => !viewed.has(f.path));
      if (next) go(next.path);
    },
    composing: () => Boolean(comp),
    closeComposer() {
      if (comp && !comp.sending) setComp(null);
    },
    presenting: () => presenting,
    step(by) {
      if (!presenting) return;
      const next = at + by;
      if (next >= stops.length) return stopTour();
      goStop(Math.max(0, next));
    },
    stopPresenting: () => stopTour(),
  };

  if (!data)
    return (
      <div className="doc" id="doc">
        <div className="empty">{q.error ? `No se pudieron leer los archivos: ${q.error.message}` : 'Leyendo los archivos de GitHub…'}</div>
      </div>
    );
  if (!files.length)
    return (
      <div className="doc" id="doc">
        {v.item.preview?.live && (
          <div className="ftool">
            <SourceSwitch item={v.item} prCount={0} />
          </div>
        )}
        <div className="empty">{data.error ? `GitHub no respondió: ${data.error}` : <b>{capital(w.change.the)} no cambia ningún archivo</b>}</div>
      </div>
    );

  const review0 = read?.review ?? null;
  const pending = pendingOf(review0);
  const open = (path: string) => data.threads.filter((t) => t.path === path && !t.isResolved).length;
  const pendingIn = (path: string) => pending.filter((x) => x.t.path === path).length;
  const lower = filter.toLowerCase();
  const byDir = new Map<string, PrFile[]>();
  for (const f of files.filter((x) => !lower || x.path.toLowerCase().includes(lower))) {
    const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir)!.push(f);
  }
  const rows = [...byDir].map(([dir, list]) => (
    <Fragment key={dir}>
      {dir && (
        <div className="fdir" title={dir}>
          <bdi>{dir}/</bdi>
        </div>
      )}
      {list.map((f) => {
        const talk = open(f.path);
        const seen = viewed.has(f.path);
        const pd = pendingIn(f.path);
        return (
          <button key={f.path} className={`ffile${seen ? ' seen' : ''}`} data-path={f.path} aria-current={f.path === shown} onClick={() => go(f.path)}>
            <span className={`fst ${f.status}`} title={f.status}>
              {FILE_STATUS[f.status] ?? '?'}
            </span>
            <span className="nm">{f.path.split('/').pop()}</span>
            {pd > 0 && (
              <span className="pd" title={`${pd} en tu revisión`}>
                ✎{pd}
              </span>
            )}
            {talk > 0 && (
              <span className="talk" title={`${talk} sin resolver`}>
                {TALK}
                {talk}
              </span>
            )}
            {seen ? (
              <span className="ck" title="Visto">
                ✓
              </span>
            ) : (
              <span className="addel">
                <span className="a">+{f.additions}</span> <span className="d">−{f.deletions}</span>
              </span>
            )}
          </button>
        );
      })}
    </Fragment>
  ));
  const add = files.reduce((s, f) => s + f.additions, 0);
  const del = files.reduce((s, f) => s + f.deletions, 0);
  const url = /^[\w.-]+\/[\w.-]+$/.test(v.item.repo) && data.pr ? `https://github.com/${v.item.repo}/pull/${data.pr}` : null;
  const setMode = (m: 'unified' | 'split') => {
    mode = m;
    try {
      localStorage.setItem('ronin-diff-mode', m);
    } catch {
      /* sin storage */
    }
    redraw();
  };
  const seenCount = files.filter((f) => viewed.has(f.path)).length;
  const reviewOpen = review.p?.at === 'files';
  const rwrap = (button: React.ReactNode) => (
    <div className="actions rwrap">
      {button}
      <div className="rpanel-slot">{reviewOpen && <ReviewPanel v={v} review={review} />}</div>
    </div>
  );
  const openReview = (e: React.MouseEvent) => {
    e.stopPropagation();
    review.open('files');
  };
  const carry = v.decidable
    ? pending.length > 0 && (
        <span className="m dcarry">
          {oneOr(pending.length, 'Un comentario', `${pending.length} comentarios`)} para ronin: los lleva <b>Ajustar</b> <kbd>P</kbd>
        </span>
      )
    : review0
      ? rwrap(
          <button className="btn-s primary frevb" aria-haspopup="dialog" aria-expanded={reviewOpen} onClick={openReview}>
            Terminar revisión <span className="rn">{pending.length}</span> ▾
          </button>,
        )
      : v.reviewable &&
        rwrap(
          <button className="btn-s frevb" aria-haspopup="dialog" aria-expanded={reviewOpen} onClick={openReview}>
            Revisar ▾
          </button>,
        );
  const live: FilesCtx = {
    item: v.item,
    data,
    ronin: v.detail?.data?.ronin,
    review: review0,
    comp,
    box,
    busy: new Set(busy),
    // Presenting, unified: the balloon points at one line, not at a pair.
    split: !presenting && (isMobile() ? 'unified' : mode) === 'split',
    contents,
    exp,
    setComp,
    openComposer,
    focus: () => {
      focusBox.current = true;
    },
    send,
    // On an open PR that isn't a draft (a spec's goes through its review), for whoever may ask ronin.
    askRonin:
      canDo(v.item.repo, 'acciones') && v.detail?.data?.pr?.state === 'OPEN' && !v.detail.data.pr.isDraft && !isSpecPr(v.detail.data.pr) ? askRonin : null,
    resolve,
    deletePending,
    showMore,
    suggest() {
      const c = comp;
      const file = c && files.find((f) => f.path === c.path);
      if (!c || !file || c.line === undefined) return;
      setComp({
        ...c,
        text: `${c.text.trim() ? `${c.text.replace(/\s+$/, '')}\n\n` : ''}\`\`\`suggestion\n${linesForSuggestion(file, { line: c.line, startLine: c.startLine }).join('\n')}\n\`\`\`\n`,
        preview: false,
      });
      focusBox.current = true;
    },
  };
  latest.current = {
    ctx: live,
    toggle: (f) => (presenting ? setTourOpen({ ...tourOpen, [f.path]: isFolded(f) }) : setFold({ ...fold, [f.path]: !isFolded(f) })),
    setViewed: (path, on) => void setViewed(path, on),
  };
  // Any other PR the person can comment on: what they select gets the same menu (#796).
  const notesOn = !specOpen && Boolean(live.askRonin);
  const ctx: FilesCtx = {
    ...live,
    ...calls,
    askRonin: live.askRonin ? calls.askRonin : null,
    ...(specOpen ? { specSession: specOpen } : {}),
    ...(notesOn ? { notesOn } : {}),
  };
  // The file in view is the one marked in the tree: read once a frame, as
  // scrolling sends many events in one.
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const diffs = e.currentTarget;
    if (scrollFrame.current) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0;
      followView(diffs);
    });
  };
  const followView = (diffs: HTMLElement) => {
    const top = diffs.getBoundingClientRect().top + 48;
    let at: string | null = null;
    for (const card of diffs.querySelectorAll<HTMLElement>('.fcard')) if (card.getBoundingClientRect().top <= top) at = card.dataset.file ?? null;
    if (!at || at === inView.current) return;
    inView.current = at;
    keepView(`files:${key}:cur`, at);
    markInView(at);
  };
  const canAsk = canDo(v.item.repo, 'acciones');
  // A part's questions and "Me convence" (#479).
  const reviewed = new Set(pq.data?.reviewed ?? []);
  const curPart = stop && stop.part >= 0 ? { path: tourPath!, part: stop.part, lines: pres!.files[stop.file].parts[stop.part] } : null;
  const qa: PartQa | undefined = curPart
    ? {
        open: qAt === at,
        toggle: () => setQAt(qAt === at ? null : at),
        asked: (pq.data?.questions ?? []).filter((x) => x.path === curPart.path && x.part === curPart.part),
        reviewed: reviewed.has(partId(curPart.path, curPart.part)),
        setReviewed: (on) =>
          void partActions.setReviewed(curPart.path, curPart.part, on).catch((e) => {
            if (!failed(e)) shell.toast(`No se pudo marcar la parte: ${(e as Error).message}`);
          }),
        canAsk,
        canComment: stale
          ? `La presentación es de una versión anterior: sus líneas pueden no coincidir con ${w.change.the}`
          : !canAsk
            ? 'Comentar necesita el permiso de acciones en el repositorio'
            : null,
        async ask(question) {
          try {
            await partActions.ask(curPart.path, curPart.part, question);
            return true;
          } catch (e) {
            if (!failed(e)) shell.toast(`No se pudo preguntar: ${(e as Error).message}`);
            return false;
          }
        },
        // Into the person's review (started if needed), on the part's lines.
        async comment(question, answer) {
          const { from, to, old } = curPart.lines;
          try {
            await action({
              action: 'comment',
              path: curPart.path,
              commitId: data.headSha,
              subject: 'line',
              side: old ? 'LEFT' : 'RIGHT',
              line: to,
              ...(from !== to ? { startLine: from } : {}),
              text: questionComment(question, answer, w),
              review: true,
            });
            shell.toast(review0 ? 'Sumado a tu revisión.' : `Empezaste una revisión: nadie la ve hasta que la mandes${v.decidable ? ' con Ajustar' : ''}.`);
            void rereadFiles(qc, shell, key);
          } catch (e) {
            if (!failed(e)) shell.toast(`No se pudo comentar: ${(e as Error).message}`);
          }
        },
      }
    : undefined;
  const talk = presenting && (
    <StopTalk
      p={pres!}
      stops={stops}
      at={at}
      repo={v.item.repo}
      balloon={tourMode === 'bubble'}
      prev={() => keys.current?.step(-1)}
      next={() => keys.current?.step(1)}
      qa={qa}
    />
  );
  // The current part's lines lit and the rest of its file dimmed; what no part explains, marked.
  const tourOf = (f: PrFile) => {
    if (!presenting) return undefined;
    const pf = pres!.files.find((x) => x.path === f.path);
    const part = stop && stop.part >= 0 && f.path === tourPath ? pres!.files[stop.file].parts[stop.part] : null;
    return { here: f.path === tourPath, lit: part ? litLines(f, part) : null, uncovered: pf ? uncoveredLines(pf) : new Set<string>() };
  };
  return (
    <div className={`doc files${tree ? ' tree' : ''}${presenting ? ` presenting tour-${tourMode}` : ''}`} id="doc" data-key={`${key}:files`}>
      {presenting ? (
        <TourRail p={pres!} stops={stops} at={at} go={goStop} mode={tourMode} setMode={setTourMode} source={prow!.source} reviewed={reviewed} />
      ) : (
        <div className="ftree">
          <div className="ftop">
            <input
              type="search"
              id="fq"
              placeholder="Filtrar archivos"
              value={filter}
              aria-label="Filtrar archivos"
              onChange={(e) => setFilter(e.target.value)}
            />
            <button className="btn-s ftreex" onClick={() => setTree(!tree)}>
              Cerrar
            </button>
          </div>
          <div className="fseen">
            <span className="fprog-bar">
              <i style={{ width: `${(seenCount / files.length) * 100}%` }} />
            </span>
            {seenCount} de {files.length} vistos
          </div>
          <div className="frows" id="ftrows">
            {rows.length ? rows : <p className="none">Ningún archivo coincide.</p>}
          </div>
        </div>
      )}
      <div className="fdiffs" id="fdiffs" onScroll={onScroll}>
        <div className="ftool">
          <button className="btn-s ftreebtn" onClick={() => setTree(!tree)}>
            Archivos ▾
          </button>
          <SourceSwitch item={v.item} prCount={files.length} />
          <span className="seg">
            <button aria-pressed={mode === 'unified'} onClick={() => setMode('unified')}>
              Unificado
            </button>
            <button aria-pressed={mode === 'split'} onClick={() => setMode('split')}>
              Lado a lado
            </button>
          </span>
          <PresentButton
            repo={v.item.repo}
            row={prow}
            stale={stale}
            presenting={presenting}
            canAsk={canAsk}
            asking={asking}
            start={startTour}
            ask={() => void ask(prow?.status === 'ready')}
            stop={stopTour}
          />
          <span>
            {files.length} {files.length === 1 ? 'archivo' : 'archivos'} ·{' '}
            <span className="addel">
              <span className="a">+{add}</span> <span className="d">−{del}</span>
            </span>
          </span>
          {data.error && <span className="bad">GitHub no respondió: {data.error}</span>}
          <span className="m hint-c">Clic en un número de línea para comentarla</span>
          {carry}
          {url && (
            <a className="gh" href={`${url}/files`} target="_blank" rel="noopener">
              En GitHub ↗
            </a>
          )}
        </div>
        {presenting && <TourBanner repo={v.item.repo} row={prow!} stale={stale} canAsk={canAsk} redo={() => void ask(true)} />}
        <div className="fcards" ref={cardsRef}>
          {files.map((f) => (
            <FileCard
              key={f.path}
              ctx={ctx}
              file={f}
              folded={isFolded(f)}
              seen={viewed.has(f.path)}
              explicit={fold[f.path] !== undefined}
              tour={tourOf(f)}
              eager={f.path === shown || f.path === tourPath || f.path === comp?.path}
              content={contentState(contents.get(`${key}|${f.path}`))}
              calls={calls}
            />
          ))}
          {talk && tourMode === 'bubble' && (
            <div className="balloon" ref={balloonRef} aria-live="polite">
              {talk}
            </div>
          )}
        </div>
        {specOpen && <CommentsBar item={v.item.id} session={specOpen} />}
        {notesOn && <PrCommentsBar item={v.item.id} />}
      </div>
      {talk && tourMode === 'panel' && (
        <aside className="tour-narr" aria-live="polite">
          {talk}
        </aside>
      )}
    </div>
  );
}

// Presenting (#479): whether it's the file of the stop, its lines lit, and what no part explains.
export interface CardTour {
  here: boolean;
  lit: Set<string> | null;
  uncovered: Set<string>;
}

// `eager`: its diff is drawn now, without waiting to be near the view: the
// file gone to (j/k, the tree, a comment), the stop of the walk, the one
// being commented.
interface CardProps {
  ctx: FilesCtx;
  file: PrFile;
  folded: boolean;
  seen: boolean;
  explicit: boolean;
  tour?: CardTour;
  eager: boolean;
  // What was read of the whole file, for "show more lines": the map is the tab's, and changes in place.
  content: string;
  calls: CardCalls;
}

// What a card calls: the tab's, plus its own fold and "viewed".
type CardCalls = Pick<FilesCtx, 'setComp' | 'openComposer' | 'focus' | 'send' | 'resolve' | 'deletePending' | 'showMore' | 'suggest'> & {
  askRonin: () => Promise<void>;
  toggle(file: PrFile): void;
  setViewed(path: string, on: boolean): void;
};

interface Latest {
  ctx: FilesCtx;
  toggle(file: PrFile): void;
  setViewed(path: string, on: boolean): void;
}

const contentState = (c: Content | undefined) => (c ? `${c.lines ? c.lines.length : '-'}:${c.loading ? 1 : 0}:${c.error ?? ''}` : '');

// A card is drawn again only when something of its own changed (#504): with
// hundreds of files, every "viewed", comment or reading of the PR drew all
// of them. Presenting, every one is, as the walk lights and dims them.
const FileCard = memo(FileCardView, (prev, next) => {
  if (prev.tour || next.tour) return false;
  const p = prev.ctx;
  const n = next.ctx;
  const path = next.file.path;
  return (
    prev.file === next.file &&
    prev.folded === next.folded &&
    prev.seen === next.seen &&
    prev.explicit === next.explicit &&
    prev.eager === next.eager &&
    prev.content === next.content &&
    p.item === n.item &&
    p.data.threads === n.data.threads &&
    p.data.headSha === n.data.headSha &&
    p.review === n.review &&
    p.ronin === n.ronin &&
    p.split === n.split &&
    Boolean(p.askRonin) === Boolean(n.askRonin) &&
    p.specSession === n.specSession &&
    p.notesOn === n.notesOn &&
    p.exp[path] === n.exp[path] &&
    [...p.busy].join() === [...n.busy].join() &&
    sameComposer(p.comp, n.comp, path)
  );
});

// Whether what's being written changed for this file: every one carries
// its file, a reply or an edit its thread's; one without, for all of them.
function sameComposer(a: Composing | null, b: Composing | null, path: string): boolean {
  if (a === b) return true;
  const here = (c: Composing | null) => Boolean(c && (!c.path || c.path === path));
  return !here(a) && !here(b);
}

function FileCardView({ ctx, file, folded, seen, explicit, tour, eager, calls }: CardProps) {
  const toggle = () => calls.toggle(file);
  const setViewed = (on: boolean) => calls.setViewed(file.path, on);
  const [card, near] = useNear(eager || folded);
  const parts = file.path.split('/');
  const name = parts.pop();
  const own = threadsSeen(ctx.data.threads, ctx.review, file.path);
  const c = ctx.comp;
  // A Markdown file, rendered unless asked for its code (#772).
  const markdown = isMarkdown(file.path) && file.status !== 'removed';
  const [mode, setMode] = useMdMode(`${ctx.item.id}|${file.path}`);
  // What's selected in Código gets the draft's menu (#796): on a line of the new side its diff shows.
  const notes = useDraftComments(ctx.item.id);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const onCode = (e: React.MouseEvent<HTMLElement>) => {
    if (!ctx.notesOn) return;
    const sel = window.getSelection();
    const quote = sel?.toString().trim();
    if (!sel || !quote || !sel.rangeCount) return;
    const rowOf = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>('tr[data-k]');
    const first = rowOf(sel.anchorNode);
    const last = rowOf(sel.focusNode);
    const card = e.currentTarget.closest('.fcard')?.getBoundingClientRect();
    if (!first || !last || !card || !e.currentTarget.contains(first)) return;
    const lines = [first, last]
      .map((r) => r.dataset.k ?? '')
      .filter((k) => k.startsWith('n'))
      .map((k) => Number(k.slice(1)));
    if (!lines.length) return;
    const line = Math.max(...lines);
    if (!diffLines(file.patch).has(line)) return;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    setMenu({
      x: rect.left + rect.width / 2 - card.left,
      y: rect.top - card.top - 8,
      quote: quote.slice(0, 300),
      start: (kind) => startComment(ctx.item.id, { file: file.path, at: { mode: 'code', line }, where: `línea ${line}`, quote: quote.slice(0, 300), kind }),
    });
  };
  const cctx: FilesCtx = ctx.notesOn
    ? {
        ...ctx,
        notes: (path, line) => {
          const here = notes.filter((n) => n.file === path && n.at.mode === 'code' && n.at.line === line);
          return here.length ? here.map((n) => <CommentCard key={n.id} item={ctx.item.id} c={n} />) : null;
        },
      }
    : ctx;
  const header = (
    <header>
      <button className="fold" aria-expanded={!folded} aria-label={folded ? 'Abrir' : 'Plegar'} onClick={toggle}>
        <span className="chev">▸</span>
      </button>
      <span className="p" title={file.path}>
        {file.previousPath && <span>{file.previousPath} → </span>}
        <span>{parts.length ? `${parts.join('/')}/` : ''}</span>
        <b>{name}</b>
      </span>
      {tour && tour.uncovered.size > 0 && (
        <span className="tour-miss" title="Líneas de código cambiadas que ninguna parte explica">
          {tour.uncovered.size} sin explicar
        </span>
      )}
      {markdown && !folded && <MdToggle mode={mode} set={setMode} />}
      <span className="addel">
        <span className="a">+{file.additions}</span> <span className="d">−{file.deletions}</span>
      </span>
      <button className="btn-s fcfile" title="Comentar el archivo entero" onClick={() => ctx.openComposer({ path: file.path, subject: 'file' })}>
        Comentar archivo
      </button>
      <label className={`fviewed${seen ? ' on' : ''}`}>
        <input type="checkbox" checked={seen} onChange={(e) => setViewed(e.target.checked)} /> Visto
      </label>
    </header>
  );
  const comp = c && c.path === file.path && c.subject === 'file' ? <Composer ctx={ctx} file={file} /> : null;
  if (folded) {
    const big = !seen && file.additions + file.deletions > BIG_DIFF_LINES && !explicit;
    return (
      <section className={`fcard folded${tour && !tour.here ? ' off' : ''}`} id={fileAnchor(file.path)} data-file={file.path} style={sized(HEADER_PX)}>
        {header}
        {comp && <div className="ftop-threads">{comp}</div>}
        {big && (
          <button className="fbig" onClick={toggle}>
            Diff grande ({file.additions + file.deletions} líneas): abrirlo
          </button>
        )}
      </section>
    );
  }
  // Far from the view: as tall as its lines, without them (#504).
  if (!near)
    return (
      <section
        className={`fcard${tour && !tour.here ? ' off' : ''}`}
        id={fileAnchor(file.path)}
        data-file={file.path}
        ref={card}
        style={sized(HEADER_PX + estimatedHeight(file))}
      >
        {header}
        <div className="fpend" style={{ height: estimatedHeight(file) }} aria-hidden="true" />
      </section>
    );
  const body = file.patch ? diffRows(cctx, file, own) : null;
  // On top: what's about the whole file, and what's on lines no longer in the diff.
  const top = own.filter((t) => !body?.placed.has(t));
  const above = top.length > 0 || comp;
  return (
    <section
      className={`fcard${tour && !tour.here ? ' off' : ''}`}
      id={fileAnchor(file.path)}
      data-file={file.path}
      ref={card}
      style={sized(HEADER_PX + estimatedHeight(file))}
    >
      {header}
      {above && (
        <div className="ftop-threads">
          {top.map((t) => (
            <FileThread key={t.url} ctx={ctx} t={t} Composer={Composer} />
          ))}
          {comp}
        </div>
      )}
      {markdown && mode === 'view' ? (
        <PrMdView
          item={ctx.item.id}
          path={file.path}
          repo={ctx.item.repo}
          {...(ctx.specSession ? { notes: 'spec' as const } : ctx.notesOn ? { notes: 'pr' as const, ...(file.patch ? { patch: file.patch } : {}) } : {})}
        />
      ) : body ? (
        <div onMouseUp={onCode}>
          <DiffTable ctx={cctx} file={file} rows={body.rows} Composer={Composer} tour={tour} />
        </div>
      ) : (
        <p className="nodiff">
          GitHub no muestra el diff de este archivo
          {file.status === 'renamed' && !file.additions && !file.deletions ? ': solo se renombró' : ' (binario o demasiado grande)'}.
        </p>
      )}
      {menu && <CommentMenu at={menu} close={() => setMenu(null)} />}
    </section>
  );
}

// Whether a card's diff is drawn (#504): once it comes near the view, and
// from then on, so what was read stays as it was. A PR with hundreds of
// files drew every line at once: 17.400 rows, and the page stuck for
// seconds. The view is the list of diffs when it scrolls on its own, or
// the page (a phone); without an IntersectionObserver (the tests), all at once.
function useNear(eager: boolean): [RefObject<HTMLElement | null>, boolean] {
  const ref = useRef<HTMLElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (near || eager || !el) return;
    const list = el.closest<HTMLElement>('#fdiffs');
    const root = list && getComputedStyle(list).overflowY !== 'visible' ? list : null;
    const io = new IntersectionObserver(
      (seen) => {
        if (seen.some((e) => e.isIntersecting)) setNear(true);
      },
      { root, rootMargin: `${NEAR_PX}px 0px` },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [near, eager]);
  // Drawn once, it stays: going to it and back doesn't hide it again.
  useEffect(() => {
    if (eager && !near) setNear(true);
  }, [eager, near]);
  return [ref, near || eager];
}

// How far ahead of the view a card is drawn: a few screens.
const NEAR_PX = 1500;
// table.fdiff's line: 12px at 1.55; a card's header.
const ROW_PX = 18.6;
const HEADER_PX = 34;

// The size a card out of view stands for (content-visibility, app.css),
// until the browser lays it out once and keeps the real one.
const sized = (px: number) => ({ containIntrinsicSize: `auto ${px}px` });

function estimatedHeight(file: PrFile): number {
  return Math.round((file.patch ? file.patch.split('\n').length : 1) * ROW_PX);
}

// Writing a comment: on a line or a range, on the file, a reply, or editing a pending one.
function Composer({ ctx, file }: { ctx: FilesCtx; file: PrFile | null }) {
  const session = useSession();
  const markdown = useMarkdown();
  const c = ctx.comp!;
  const where =
    c.reply || c.edit
      ? ''
      : c.subject === 'file'
        ? 'el archivo entero'
        : c.startLine
          ? `líneas ${c.startLine}–${c.line}${c.side === 'LEFT' ? ' (versión anterior)' : ''}`
          : `línea ${c.line}${c.side === 'LEFT' ? ' (versión anterior)' : ''}`;
  const canSuggest = !c.reply && !c.edit && c.subject === 'line' && c.side === 'RIGHT' && file;
  const send = (m: 'now' | 'review' | 'edit', label: string, primary: boolean) => (
    <button className={`btn-s${primary ? ' primary' : ''}`} disabled={Boolean(c.sending)} onClick={() => void ctx.send(m)}>
      {c.sending === m ? 'Enviando…' : label}
    </button>
  );
  // As in GitHub: once a review is started, what's written goes into it.
  // A new comment can also be a change asked of ronin right there (#491).
  const ask = !c.reply && !c.edit && ctx.askRonin && (
    <button
      className="btn-s"
      title="ronin lo cambia en estas líneas y responde en el Historial. No se comenta nada en GitHub."
      disabled={Boolean(c.sending)}
      onClick={() => void ctx.askRonin!()}
    >
      {c.sending === 'ronin' ? 'Pidiendo…' : 'Pedírselo a ronin'}
    </button>
  );
  const buttons = c.edit ? (
    send('edit', 'Guardar', true)
  ) : ctx.review ? (
    <>
      {ask}
      {send('review', 'Sumar a la revisión', true)}
    </>
  ) : (
    <>
      {ask}
      {send('now', c.reply ? 'Responder ya' : 'Comentar ya', false)}
      {send('review', 'Empezar una revisión', true)}
    </>
  );
  return (
    <div className="dcomp">
      <div className="dct">
        <button
          className="dtb"
          aria-selected={!c.preview}
          onClick={() => {
            ctx.setComp({ ...c, preview: false });
            ctx.focus();
          }}
        >
          Escribir
        </button>
        <button className="dtb" aria-selected={Boolean(c.preview)} onClick={() => ctx.setComp({ ...c, preview: true })}>
          Vista previa
        </button>
        {canSuggest && (
          <button className="dtool" title="Proponer el código que va en esas líneas" onClick={ctx.suggest}>
            ± Sugerir cambio
          </button>
        )}
        <span className="where">{where}</span>
      </div>
      {c.preview ? (
        <div
          className="dpv md"
          dangerouslySetInnerHTML={{ __html: c.text.trim() ? markdown.html(c.text, ctx.item.repo) : '<p class="m">Nada para mostrar.</p>' }}
        />
      ) : (
        <textarea
          id="fcbox"
          ref={ctx.box}
          rows={4}
          placeholder={`${c.reply ? 'Respuesta' : 'Comentario'} (markdown). Ctrl+Enter ${c.edit ? 'lo guarda' : ctx.review ? 'lo suma a tu revisión' : 'empieza una revisión'}.`}
          value={c.text}
          onChange={(e) => ctx.setComp({ ...c, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void ctx.send();
            if (e.key === 'Escape') {
              e.stopPropagation();
              ctx.setComp(null);
            }
          }}
        />
      )}
      <div className="dfoot">
        {c.error ? (
          <span className="bad">{c.error}</span>
        ) : (
          <span className="m">
            {c.reply ? '' : c.subject === 'line' ? 'Shift+clic en otro número para elegir varias líneas. ' : ''}Comentas como {session.me}.
          </span>
        )}
        <button className="btn-s" onClick={() => ctx.setComp(null)}>
          Cancelar
        </button>
        {buttons}
      </div>
    </div>
  );
}
