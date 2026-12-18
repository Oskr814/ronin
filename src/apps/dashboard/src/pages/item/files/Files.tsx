import { SourceSwitch } from './LiveFiles.js';
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, type MutableRefObject } from 'react';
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
import { filesCaps, filesKey, reloadFiles, type FilesRead } from './model.js';
import { useArrived, useVisit } from './heads.js';
import { chooseCommit, rangeCommits, takeCameFrom, useCommits } from './commits.js';
import { canDo } from '@apps/dashboard/src/shell/state.js';
import { chatMark } from '@apps/dashboard/src/lib/chat/refs.js';
import { prefs } from './prefs.js';
import type { Composing, FilesCtx } from './types.js';
import { contents, contentState, dropOldContents, useShowMore } from './useShowMore.js';
import { useFilesApi } from './useFilesApi.js';
import { useThreadActions } from './useThreadActions.js';
import { useComposer } from './useComposer.js';
import { usePresent } from './usePresent.js';
import { useFileNav } from './useFileNav.js';
import { useCardCalls } from './useCardCalls.js';
import { FileCard } from './components/FileCard.js';
import { FileTree } from './components/FileTree.js';
import { ReviewButton } from './components/ReviewButton.js';
import { Toolbar } from './components/Toolbar.js';
import { useTree } from './components/TreeButton.js';
import { PresentationCard } from './components/PresentationCard.js';
import { inFolderOrder } from './folders.js';
import { AskContext, useAskPr, useDeleteThread, usePrQuestions, useResolveThread, useWatch, type Asking } from './companion.js';
import { unsentByFile, useAskChange, usePrChanges } from './changes.js';
import { changesShown } from './components/ChangeActions.js';
import { RoninList } from './components/RoninList.js';
import { changeThread, roninByFile, roninEntries, type RoninEntry } from './ronin.js';

// A PR's Archivos (#111): the files on the left, hidden until asked for
// (#1077), and their diffs on the right, each review thread under the line it's on. Commenting, replying,
// resolving and "Viewed" are done as whoever is logged in, as in GitHub's
// "Files changed" (POST /files/actions).

// What the page's keys do in Archivos (j/k, v), and whether a comment is
// being written (Escape closes it).
export interface FilesKeys {
  move(step: 1 | -1): void;
  viewed(): void;
  composing(): boolean;
  closeComposer(): void;
}

export function Files({ v, q, review, keys }: { v: ItemPage; q: UseQueryResult<FilesRead>; review: Review; keys: MutableRefObject<FilesKeys | null> }) {
  const shell = useShell();
  const w = useWords()(v.item.repo);
  const key = v.item.id;
  // A spec's PR while its conversation goes on: its Markdown takes comments to ronin (#772).
  const spec = useSpec(v.item.id, Boolean(v.item.spec)).data?.session;
  const specOpen = spec && spec.status !== 'closed' && spec.prState === 'open' && canDo(v.item.repo, 'acciones') ? spec.id : null;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [cur, setCur] = useViewState<string | null>(`files:${key}:cur`, null);
  const [fold, setFold] = useViewState<Record<string, boolean>>(`files:${key}:fold`, {});
  const [exp, setExp] = useViewState<Record<string, Record<string, number>>>(`files:${key}:exp`, {});
  const [filter, setFilter] = useViewState(`files:${key}:q`, '');
  const [tree, setTree] = useTree();
  const [comp, setComp] = useViewState<Composing | null>(`files:${key}:comp`, null);
  const [busy, setBusy] = useViewState<string[]>(`files:${key}:busy`, []);
  const read = q.data;
  const data = read?.data;
  const viewed = new Set(read?.viewed ?? []);
  const caps = filesCaps(v.item.repo);
  dropOldContents(key, data);
  // Commits that arrived while it's shown wait for Recargar (#955); what changed
  // since the person's last visit goes back to not viewed.
  const qc = useQueryClient();
  const arrivedHead = useArrived(key);
  const commitsView = useCommits(key, Boolean(arrivedHead)).data;
  const unview = useCallback(
    (paths: string[]) => qc.setQueryData<FilesRead>(filesKey(key), (old) => old && { ...old, viewed: old.viewed.filter((p) => !paths.includes(p)) }),
    [qc, key],
  );
  useVisit(key, data?.headSha, unview);

  const api = useFilesApi(key);
  // The PR's companion (#898): what was asked of it, and Archivos keeping it up while it's open.
  const asked = usePrQuestions(key, true).data;
  // Only where a question can be asked: the PR open, not a draft nor a spec's, and the person allowed.
  const pr = v.detail?.data?.pr;
  const companionOn = Boolean(pr && pr.state === 'OPEN' && !pr.isDraft && !isSpecPr(pr) && !specOpen && canDo(v.item.repo, 'acciones'));
  useWatch(key, companionOn);
  const askPr = useAskPr(key);
  const resolveThread = useResolveThread(key);
  const deleteThread = useDeleteThread(key);
  const askChange = useAskChange(key);
  // The changes asked of it (part 6). With the questions, what was asked of ronin (#960):
  // counted by file in the tree, listed behind the toolbar's «ronin · N», marked on their lines.
  const changes = usePrChanges(key, companionOn).data;
  const roninAsked = useMemo(() => roninEntries(asked, changes?.changes), [asked, changes]);
  const roninOn = useMemo(() => roninByFile(roninAsked), [roninAsked]);
  const unsent = useMemo(() => unsentByFile(changes), [changes]);
  const [onlyRonin, setOnlyRonin] = useViewState(`files:${key}:ronin`, false);
  // The list opens by itself while there are changes to send or discard: it took the place of their panel.
  const [roninList, setRoninList] = useViewState<boolean | null>(`files:${key}:rn`, null);
  const roninOpen = roninAsked.length > 0 && (roninList ?? changesShown(changes));
  // ronin's presentation of the PR (#898, part 3), above the diffs.
  const present = usePresent(key, data, api.failed);
  const isFolded = (file: PrFile) => fold[file.path] ?? (viewed.has(file.path) || file.additions + file.deletions > BIG_DIFF_LINES);
  const { latest, calls } = useCardCalls();
  const all = inFolderOrder(data?.files ?? []);
  // «Con ronin» (#960): only the files something was asked about, in the tree and the diffs.
  const files = onlyRonin && roninOn.size ? all.filter((f) => roninOn.has(f.path)) : all;
  const nav = useFileNav({ key, data, files, cur, setCur, setTree, fold, setFold, viewed, isFolded, redraw });
  const { go, shown, now } = nav;
  const composer = useComposer({ key, repo: v.item.repo, w, read, comp, setComp, api, files: all });
  const { setViewed, resolve, deletePending } = useThreadActions({ key, read, api, busy, setBusy, fold, setFold });
  const showMore = useShowMore(key, exp, setExp, redraw, api.failed);
  // Marked viewed, by its checkbox or with v: the file folds in place, its
  // header where it was, and the next file comes right under it (#871).
  const markViewed = (path: string, on: boolean) => {
    if (on) nav.foldInPlace(path);
    void setViewed(path, on);
  };

  // React sets the tree's mark against what it drew last, not against what
  // scrolling left on the page: after each drawing, the mark where it is now.
  useLayoutEffect(() => nav.markInView(now() ?? null));
  // Back from a commit opened from a change's thread (#1028): to that thread,
  // once the files are there. Only then: `go` changes on every drawing.
  const ready = Boolean(data);
  useEffect(() => {
    const from = ready ? takeCameFrom(key) : null;
    if (from) go(from.path, undefined, from.thread);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, key]);
  keys.current = {
    // j/k: the next file or the one before.
    move(step) {
      if (!files.length) return;
      const i = files.findIndex((f) => f.path === now());
      go(files[Math.max(0, Math.min(files.length - 1, i + step))].path);
    },
    // v: the file in view goes viewed (or back), folded in place.
    viewed() {
      const at = now();
      if (!files.length || !at || !caps.viewed) return;
      markViewed(at, !viewed.has(at));
    },
    composing: () => Boolean(comp),
    closeComposer() {
      if (comp && !comp.sending) setComp(null);
    },
  };

  if (!data)
    return (
      <div className="doc" id="doc">
        <div className="empty">{q.error ? `No se pudieron leer los archivos: ${q.error.message}` : 'Leyendo los archivos de GitHub…'}</div>
      </div>
    );

  if (!all.length)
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

  const newCommits = arrivedHead && commitsView ? rangeCommits(commitsView, `${data.headSha}..${arrivedHead}`) : null;
  const arrived = arrivedHead
    ? {
        title: newCommits?.length ? newCommits.map((c) => `${c.sha.slice(0, 7)} ${c.subject}`).join('\n') : 'Llegaron commits nuevos',
        reload: () => reloadFiles(qc, key),
      }
    : null;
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
    split: (isMobile() ? 'unified' : prefs.mode) === 'split',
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
    resolvable: Boolean(v.detail?.data?.actions?.some((a) => a.id === 'resolve-thread')),
    deletePending,
    showMore,
    suggest: composer.suggest,
  };
  latest.current = {
    ctx: live,
    toggle: (f) => setFold({ ...fold, [f.path]: !isFolded(f) }),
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
    ...(changes?.changes?.length ? { changes: changes.changes } : {}),
    ...(roninAsked.length ? { roninAsked } : {}),
  };
  const sendAsk = async (at: Parameters<typeof askPr>[0], question: string) => {
    try {
      await askPr(at, question);
      return true;
    } catch (e) {
      if (!api.failed(e)) shell.toast(`No se pudo preguntar: ${(e as Error).message}`);
      return false;
    }
  };
  // On a PR the person can ask about, a «Pregunta» goes right away (#898).
  const asking: Asking | null =
    notesOn && data.headSha
      ? {
          ask: (at, question) => sendAsk({ ...at, headSha: data.headSha }, question),
          reply: (parentId, question) => sendAsk({ parentId, headSha: data.headSha }, question),
          async make(questionId) {
            try {
              await askChange({ headSha: data.headSha, questionId }, '');
              return true;
            } catch (e) {
              if (!api.failed(e)) shell.toast(`No se pudo pedir el cambio: ${(e as Error).message}`);
              return false;
            }
          },
          async resolve(rootId, on) {
            try {
              await resolveThread(rootId, on);
              return true;
            } catch (e) {
              if (!api.failed(e)) shell.toast(`No se pudo ${on ? 'resolver' : 'reabrir'} la conversación: ${(e as Error).message}`);
              return false;
            }
          },
          async remove(rootId) {
            try {
              await deleteThread(rootId);
              return true;
            } catch (e) {
              if (!api.failed(e)) shell.toast(`No se pudo borrar la conversación: ${(e as Error).message}`);
              return false;
            }
          },
          async change(at, request) {
            try {
              await askChange({ ...at, headSha: data.headSha }, request);
              shell.toast('ronin hace el cambio en el taller: queda en sus líneas, y la preview lo muestra.');
              return true;
            } catch (e) {
              if (!api.failed(e)) shell.toast(`No se pudo pedir el cambio: ${(e as Error).message}`);
              return false;
            }
          },
        }
      : null;
  const canAsk = canDo(v.item.repo, 'acciones');
  // A suggested question goes to the companion, on its lines (#898, part 3).
  const askSuggested = async (q: { path: string; from?: number; to?: number; question: string }) =>
    asking
      ? asking.ask({ path: q.path, from: q.from ?? null, to: q.to ?? q.from ?? null, quote: '' }, q.question)
      : (shell.toast('Aquí no se le puede preguntar a ronin.'), false);
  // From the list of what was asked of ronin, to its thread, lit up.
  const jump = (e: RoninEntry) => e.path && go(e.path, undefined, e.thread);

  return (
    <AskContext.Provider value={asking}>
      <div className={`doc files${tree ? ' with-tree' : ''}`} id="doc" data-key={`${key}:files`}>
        <FileTree
          files={all}
          threads={data.threads}
          pending={pending}
          viewed={viewed}
          shown={shown}
          filter={filter}
          setFilter={setFilter}
          tree={tree}
          setTree={setTree}
          go={go}
          ronin={roninOn}
          onlyRonin={onlyRonin}
          setOnlyRonin={setOnlyRonin}
          unsent={unsent}
          openCommit={(c) => chooseCommit(key, c.commitSha!, c.path ? { path: c.path, thread: changeThread(c.id) } : null)}
        />
        <div className="fdiffs" id="fdiffs" onScroll={nav.onScroll} onPointerDown={nav.onPointerDown}>
          <Toolbar
            item={v.item}
            data={data}
            files={all}
            shown={files.length}
            tree={tree}
            setTree={setTree}
            present={present}
            presentAfterReview={Boolean(v.detail?.data?.internalReviewPending)}
            ronin={roninAsked.length}
            roninOpen={roninOpen}
            toggleRonin={() => setRoninList(!roninOpen)}
            seen={caps.viewed ? all.filter((f) => viewed.has(f.path)).length : null}
            canAsk={canAsk}
            review={<ReviewButton v={v} review={review} pending={pending.length} own={review0} />}
            arrived={arrived}
            redraw={redraw}
          />
          {present.shown && (
            <PresentationCard
              repo={v.item.repo}
              row={present.ready!}
              stale={present.stale}
              canPresent={canAsk}
              canAsk={Boolean(asking)}
              asked={asked ?? []}
              go={go}
              ask={askSuggested}
              redo={() => void present.ask(true)}
              close={() => present.setOpen(false)}
            />
          )}
          {roninOpen && <RoninList item={key} repo={v.item.repo} entries={roninAsked} order={all.map((f) => f.path)} can={companionOn} jump={jump} />}
          <div className="fcards">
            {files.map((f) => (
              <FileCard
                key={f.path}
                ctx={ctx}
                file={f}
                folded={isFolded(f)}
                seen={viewed.has(f.path)}
                explicit={fold[f.path] !== undefined}
                eager={f.path === shown || f.path === comp?.path}
                content={contentState(contents.get(`${key}|${f.path}`))}
                chat={chatMark(v.item.id, f.path)}
                calls={calls}
              />
            ))}
          </div>
          {specOpen && <CommentsBar item={v.item.id} session={specOpen} />}
          {notesOn && <PrCommentsBar item={v.item.id} />}
        </div>
      </div>
    </AskContext.Provider>
  );
}
