import { SourceSwitch } from './LiveFiles.js';
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useLayoutEffect, useReducer, type MutableRefObject } from 'react';
import { useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { isMobile } from '@apps/dashboard/src/lib/format.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import type { ItemPage } from '../model.js';
import { isSpecPr } from '@apps/dashboard/src/lib/item.js';
import { useSpec } from '@apps/dashboard/src/lib/spec.js';
import { CommentsBar, PrCommentsBar } from './DraftComments.js';
import type { Review } from '../Review.js';
import { BIG_DIFF_LINES, pendingOf, type PrFile } from './diff.js';
import type { FilesRead } from './model.js';
import { canDo } from '@apps/dashboard/src/shell/state.js';
import { litLines, uncoveredLines } from './presentation.js';
import { prefs } from './prefs.js';
import type { Composing, FilesCtx } from './types.js';
import { contents, contentState, dropOldContents, useShowMore } from './useShowMore.js';
import { useFilesApi } from './useFilesApi.js';
import { useThreadActions } from './useThreadActions.js';
import { useComposer } from './useComposer.js';
import { useTour, useTourLayout } from './useTour.js';
import { useFileNav } from './useFileNav.js';
import { useCardCalls } from './useCardCalls.js';
import { partQa } from './partQa.js';
import { FileCard } from './components/FileCard.js';
import { FileTree } from './components/FileTree.js';
import { ReviewButton } from './components/ReviewButton.js';
import { StopTalk } from './components/StopTalk.js';
import { Toolbar } from './components/Toolbar.js';
import { TourBanner } from './components/TourBanner.js';
import { TourRail } from './components/TourRail.js';
import { inFolderOrder } from './folders.js';
import { AskContext, useAskPr, usePrQuestions, useWatch, type Asking } from './companion.js';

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

export function Files({ v, q, review, keys }: { v: ItemPage; q: UseQueryResult<FilesRead>; review: Review; keys: MutableRefObject<FilesKeys | null> }) {
  const shell = useShell();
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
  const read = q.data;
  const data = read?.data;
  const viewed = new Set(read?.viewed ?? []);
  dropOldContents(key, data);

  const api = useFilesApi(key);
  // The PR's companion (#898): what was asked of it, and Archivos keeping it up while it's open.
  const asked = usePrQuestions(key, true).data;
  // Only where a question can be asked: the PR open, not a draft nor a spec's, and the person allowed.
  const pr = v.detail?.data?.pr;
  useWatch(key, Boolean(pr && pr.state === 'OPEN' && !pr.isDraft && !isSpecPr(pr) && !specOpen && canDo(v.item.repo, 'acciones')));
  const askPr = useAskPr(key);
  const t = useTour(key, data, setCur, redraw, api.failed);
  const { presenting, pres, prow, stops, at, stop, tourPath, stale, tourOpen, setTourOpen } = t;
  const isFolded = (file: PrFile) =>
    presenting
      ? file.path !== tourPath && !tourOpen[file.path]
      : (fold[file.path] ?? (viewed.has(file.path) || file.additions + file.deletions > BIG_DIFF_LINES));
  const { latest, calls } = useCardCalls();
  const listed = data?.files ?? [];
  // Presenting, in the walk's order; otherwise, in the tree's (by folder).
  const files = presenting
    ? [...pres!.files.flatMap((f) => listed.filter((x) => x.path === f.path)), ...listed.filter((x) => !pres!.files.some((f) => f.path === x.path))]
    : inFolderOrder(listed);
  const nav = useFileNav({ key, data, files, cur, setCur, setTree, fold, setFold, viewed, isFolded, redraw });
  const { go, shown, now } = nav;
  const composer = useComposer({ key, decidable: v.decidable, w, read, comp, setComp, api, files });
  useTourLayout(t, redraw);
  const { setViewed, resolve, deletePending } = useThreadActions({ key, read, api, busy, setBusy, fold, setFold });
  const showMore = useShowMore(key, exp, setExp, redraw, api.failed);
  // Marked viewed, by its checkbox or with v: the file folds and the next one
  // not viewed comes up (after it, then from the top), or, with none left, it
  // stays in view. Folding alone keeps the scroll where it was, and what was
  // below the file jumps up by all its lines.
  const markViewed = (path: string, on: boolean) => {
    void setViewed(path, on);
    if (!on) return;

    viewed.add(path);
    const i = files.findIndex((f) => f.path === path);
    const next = [...files.slice(i + 1), ...files.slice(0, Math.max(0, i))].find((f) => !viewed.has(f.path));
    go(next?.path ?? path);
  };

  // React sets the tree's mark against what it drew last, not against what
  // scrolling left on the page: after each drawing, the mark where it is now.
  useLayoutEffect(() => nav.markInView(now() ?? null));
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
      markViewed(at, !viewed.has(at));
    },
    composing: () => Boolean(comp),
    closeComposer() {
      if (comp && !comp.sending) setComp(null);
    },
    presenting: () => presenting,
    step(by) {
      if (!presenting) return;
      const next = at + by;
      if (next >= stops.length) return t.stopTour();
      t.goStop(Math.max(0, next));
    },
    stopPresenting: () => t.stopTour(),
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
  const live: FilesCtx = {
    item: v.item,
    data,
    ronin: v.detail?.data?.ronin,
    review: review0,
    comp,
    box: composer.box,
    busy: new Set(busy),
    // Presenting, unified: the balloon points at one line, not at a pair.
    split: !presenting && (isMobile() ? 'unified' : prefs.mode) === 'split',
    contents,
    exp,
    setComp,
    openComposer: composer.openComposer,
    focus: composer.focus,
    send: composer.send,
    // On an open PR that isn't a draft (a spec's goes through its review), for whoever may ask ronin.
    askRonin:
      canDo(v.item.repo, 'acciones') && v.detail?.data?.pr?.state === 'OPEN' && !v.detail.data.pr.isDraft && !isSpecPr(v.detail.data.pr)
        ? composer.askRonin
        : null,
    resolve,
    deletePending,
    showMore,
    suggest: composer.suggest,
  };
  latest.current = {
    ctx: live,
    toggle: (f) => (presenting ? setTourOpen({ ...tourOpen, [f.path]: isFolded(f) }) : setFold({ ...fold, [f.path]: !isFolded(f) })),
    setViewed: markViewed,
  };
  // Any other PR the person can comment on: what they select gets the same menu (#796).
  const notesOn = !specOpen && Boolean(live.askRonin);
  const ctx: FilesCtx = {
    ...live,
    ...calls,
    askRonin: live.askRonin ? calls.askRonin : null,
    ...(specOpen ? { specSession: specOpen } : {}),
    ...(notesOn ? { notesOn } : {}),
    ...(asked?.length ? { asked } : {}),
  };
  // On a PR the person can ask about, a «Pregunta» goes right away (#898).
  const asking: Asking | null =
    notesOn && data.headSha
      ? {
          async ask(at, question) {
            try {
              await askPr({ ...at, headSha: data.headSha }, question);
              return true;
            } catch (e) {
              if (!api.failed(e)) shell.toast(`No se pudo preguntar: ${(e as Error).message}`);
              return false;
            }
          },
        }
      : null;
  const canAsk = canDo(v.item.repo, 'acciones');
  const qa = partQa({ key, t, api, headSha: data.headSha, review: review0, decidable: v.decidable, canAsk, w, shell, qc });
  const talk = presenting && (
    <StopTalk
      p={pres!}
      stops={stops}
      at={at}
      repo={v.item.repo}
      balloon={prefs.tourMode === 'bubble'}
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
    <AskContext.Provider value={asking}>
      <div className={`doc files${tree ? ' tree' : ''}${presenting ? ` presenting tour-${prefs.tourMode}` : ''}`} id="doc" data-key={`${key}:files`}>
        {presenting ? (
          <TourRail p={pres!} stops={stops} at={at} go={t.goStop} mode={prefs.tourMode} setMode={t.setTourMode} source={prow!.source} reviewed={t.reviewed} />
        ) : (
          <FileTree
            files={files}
            threads={data.threads}
            pending={pending}
            viewed={viewed}
            shown={shown}
            filter={filter}
            setFilter={setFilter}
            tree={tree}
            setTree={setTree}
            go={go}
          />
        )}
        <div className="fdiffs" id="fdiffs" onScroll={nav.onScroll}>
          <Toolbar
            item={v.item}
            data={data}
            files={files}
            tree={tree}
            setTree={setTree}
            t={t}
            canAsk={canAsk}
            review={<ReviewButton v={v} review={review} pending={pending.length} own={review0} />}
            redraw={redraw}
          />
          {presenting && <TourBanner repo={v.item.repo} row={prow!} stale={stale} canAsk={canAsk} redo={() => void t.ask(true)} />}
          <div className="fcards" ref={t.cardsRef}>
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
            {talk && prefs.tourMode === 'bubble' && (
              <div className="balloon" ref={t.balloonRef} aria-live="polite">
                {talk}
              </div>
            )}
          </div>
          {specOpen && <CommentsBar item={v.item.id} session={specOpen} />}
          {notesOn && <PrCommentsBar item={v.item.id} />}
        </div>
        {talk && prefs.tourMode === 'panel' && (
          <aside className="tour-narr" aria-live="polite">
            {talk}
          </aside>
        )}
      </div>
    </AskContext.Provider>
  );
}
