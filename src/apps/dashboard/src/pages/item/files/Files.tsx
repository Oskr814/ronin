import { RunDone } from './RunFiles.js';
import { SourceSwitch } from './SourceSwitch.js';
import { useRunSource } from './run-source.js';
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, type MutableRefObject } from 'react';
import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import { isMobile } from '@apps/dashboard/src/lib/format.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import type { ItemPage } from '../model.js';
import { PrCommentsBar } from './DraftComments.js';
import type { Review } from '../Review.js';
import { BIG_DIFF_LINES, pendingOf, type PrFile } from './diff.js';
import { filesCaps, filesKey, reloadFiles, type FilesRead, type PrFiles } from './model.js';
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
import { useFileNav } from './useFileNav.js';
import { useCardCalls } from './useCardCalls.js';
import { FileCard } from './components/FileCard.js';
import { FileTree } from './components/FileTree.js';
import { ReviewButton } from './components/ReviewButton.js';
import { Toolbar } from './components/Toolbar.js';
import { useTree } from './components/TreeButton.js';
import { useWhole } from './useWhole.js';
import { RepoTree } from './components/RepoTree.js';
import { WholeFile } from './components/WholeFile.js';
import { inFolderOrder } from './folders.js';
import { AskContext, usePrQuestions, useWatch } from './companion.js';
import { unsentByFile, usePrChanges } from './changes.js';
import { changeThread, roninByFile, roninEntries } from './ronin.js';
import { useFindingsView } from './findings/useFindingsView.js';
import { FindingPopover } from './findings/Popover.js';
import { Rail } from './findings/Rail.js';

// A PR's Archivos (#111): the files on the left, hidden until asked for
// (#1077), and their diffs on the right, each review thread under the line it's on. Commenting, replying,
// resolving and "Viewed" are done as whoever is logged in, as in GitHub's
// "Files changed" (POST /files/actions).

// What the page's keys do in Archivos (j/k, v, n/p), and whether a comment is
// being written (Escape closes it, or the finding's card open).
export interface FilesKeys {
  move(step: 1 | -1): void;
  viewed(): void;
  finding(step: 1 | -1): void;
  closeFinding(): boolean;
  composing(): boolean;
  closeComposer(): void;
}

export function Files({ v, q, review, keys }: { v: ItemPage; q: UseQueryResult<FilesRead>; review: Review; keys: MutableRefObject<FilesKeys | null> }) {
  const w = useWords()(v.item.repo);
  const key = v.item.id;
  const { phase } = useRunSource(v);
  const run = phase === 'live' || phase === 'ended' ? { count: v.runFiles!.files.length, going: phase === 'live', shown: false } : null;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [cur, setCur] = useViewState<string | null>(`files:${key}:cur`, null);
  const [fold, setFold] = useViewState<Record<string, boolean>>(`files:${key}:fold`, {});
  const [exp, setExp] = useViewState<Record<string, Record<string, number>>>(`files:${key}:exp`, {});
  const [filter, setFilter] = useViewState(`files:${key}:q`, '');
  const [tree, setTree] = useTree();
  // The tree with all the repository's files (#1146).
  const [inRepo, setInRepo] = useViewState(`files:${key}:repo`, false);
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
  // Only where a question can be asked: the PR open, not a draft, and the person allowed.
  const pr = v.detail?.data?.pr;
  const companionOn = Boolean(pr && pr.state === 'OPEN' && !pr.isDraft && canDo(v.item.repo, 'acciones'));
  useWatch(key, companionOn);
  // The changes asked of it (part 6). With the questions, what was asked of ronin (#960):
  // counted by file in the tree, listed behind the toolbar's «ronin · N», marked on their lines.
  const changes = usePrChanges(key, companionOn).data;
  const roninAsked = useMemo(() => roninEntries(asked, changes?.changes), [asked, changes]);
  const roninOn = useMemo(() => roninByFile(roninAsked), [roninAsked]);
  const unsent = useMemo(() => unsentByFile(changes), [changes]);
  const [onlyRonin, setOnlyRonin] = useViewState(`files:${key}:ronin`, false);
  // The list opens by itself while there are changes to send or discard: it took the place of their panel.
  const all = useMemo(() => inFolderOrder(data?.files ?? []), [data]);
  // «Con ronin» (#960): only the files something was asked about, in the tree and the diffs.
  const files = onlyRonin && roninOn.size ? all.filter((f) => roninOn.has(f.path)) : all;
  // The findings on the code (#1149): a big diff with some still to resolve starts open.
  const fxGo = (path: string, comment?: string, thread?: string) => nav.go(path, comment, thread);
  const fx = useFindingsView({ key, files: all, on: Boolean(data?.headSha), go: fxGo, failed: api.failed });
  // A removed file starts folded too (#1182): its lines, all red, are a click away.
  const isFolded = (file: PrFile) =>
    fold[file.path] ?? (viewed.has(file.path) || file.status === 'removed' || (file.additions + file.deletions > BIG_DIFF_LINES && !fx.pending.has(file.path)));
  const { latest, calls } = useCardCalls();
  const nav = useFileNav({ key, data, files, cur, setCur, setTree, fold, setFold, viewed, isFolded, redraw });
  const { shown, now } = nav;
  const { whole, showWhole, go } = useWhole({ key, headSha: data?.headSha, nav, setTree });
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
      if (!files.length || whole) return;
      const i = files.findIndex((f) => f.path === now());
      go(files[Math.max(0, Math.min(files.length - 1, i + step))].path);
    },
    // v: the file in view goes viewed (or back), folded in place.
    viewed() {
      const at = now();
      if (!files.length || !at || !caps.viewed || whole) return;
      markViewed(at, !viewed.has(at));
    },
    // n/p: the next finding still to resolve, or the one before, its card pinned.
    finding: fx.step,
    closeFinding: fx.close,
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
        {(v.item.preview?.live || run) && (
          <div className="ftool">
            <SourceSwitch item={v.item} prCount={0} run={run} />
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
    bot: v.detail?.data?.roninBot ? v.detail.data.ronin : undefined,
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
    // On an open PR that isn't a draft, for whoever may ask ronin.
    askRonin: canDo(v.item.repo, 'acciones') && v.detail?.data?.pr?.state === 'OPEN' && !v.detail.data.pr.isDraft ? composer.askRonin : null,
    resolve,
    resolvable: Boolean(v.detail?.data?.actions?.some((a) => a.id === 'resolve-thread')),
    deletePending,
    showMore,
    suggest: composer.suggest,
  };
  latest.current = {
    ctx: live,
    openWhole: (path) => showWhole({ path, sha: data.headSha }),
    toggle: (f) => setFold({ ...fold, [f.path]: !isFolded(f) }),
    setViewed: markViewed,
  };
  // Any other PR the person can comment on: what they select gets the same menu (#796).
  const notesOn = Boolean(live.askRonin);
  const ctx: FilesCtx = {
    ...live,
    ...calls,
    askRonin: live.askRonin ? calls.askRonin : null,
    ...(notesOn ? { notesOn } : {}),
    ...(asked?.length ? { asked } : {}),
    ...(changes?.changes?.length ? { changes: changes.changes } : {}),
    ...(roninAsked.length ? { roninAsked } : {}),
    ...(fx.all.length ? { findings: fx.perFile } : {}),
  };
  const canAsk = canDo(v.item.repo, 'acciones');
  // From the list of what was asked of ronin, to its thread, lit up.

  return (
    <AskContext.Provider value={Boolean(notesOn && data.headSha)}>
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
          findings={fx.pending}
          ronin={roninOn}
          onlyRonin={onlyRonin}
          setOnlyRonin={setOnlyRonin}
          unsent={unsent}
          repo={{
            on: inRepo,
            set: setInRepo,
            rows: inRepo && (
              <RepoTree
                item={key}
                repo={v.item.repo}
                sha={whole?.sha ?? data.headSha}
                changed={all}
                filter={filter}
                open={whole?.path ?? null}
                pick={(path) => showWhole({ path, sha: whole?.sha ?? data.headSha })}
              />
            ),
          }}
          openCommit={(c) => chooseCommit(key, c.commitSha!, c.path ? { path: c.path, thread: changeThread(c.id) } : null)}
        />
        <div className="fdiffs" id="fdiffs" onScroll={nav.onScroll} onPointerDown={nav.onPointerDown} onWheel={nav.onWheel} onTouchMove={nav.onWheel}>
          {whole ? (
            <WholeFile
              key={`${whole.sha}:${whole.path}`}
              item={v.item}
              whole={whole}
              headSha={data.headSha}
              change={whole.sha === data.headSha ? all.find((f) => f.path === whole.path) : undefined}
              tree={tree}
              setTree={setTree}
              show={showWhole}
              toChange={go}
            />
          ) : (
            <>
              <Toolbar
                item={v.item}
                data={data}
                files={all}
                shown={files.length}
                tree={tree}
                setTree={setTree}
                findings={fx.total}
                seen={caps.viewed ? all.filter((f) => viewed.has(f.path)).length : null}
                review={<ReviewButton v={v} review={review} pending={pending.length} own={review0} />}
                arrived={arrived}
                redraw={redraw}
                run={run}
              />
              {phase === 'done' && <RunDone v={v} />}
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
                    pending={fx.pending.get(f.path)?.n ?? 0}
                    content={contentState(contents.get(`${key}|${f.path}`))}
                    chat={chatMark(v.item.id, f.path)}
                    calls={calls}
                  />
                ))}
              </div>
              {notesOn && <PrCommentsBar item={v.item.id} />}
            </>
          )}
        </div>
        {!isMobile() && !whole && (
          <Rail findings={fx.all} threads={openThreads(data.threads)} go={fx.goFinding} goThread={(t) => go(t.path, undefined, `[data-thread="${t.id}"]`)} />
        )}
        <FindingPopover
          ref={fx.pop}
          findings={fx.all}
          order={fx.order}
          marks={fx.marks}
          stepMark={fx.stepMark}
          canResolve={canAsk}
          step={fx.step}
          toggle={fx.toggle}
          {...(canAsk ? { chat: fx.chat } : {})}
        />
      </div>
    </AskContext.Provider>
  );
}

// GitHub's conversations still open on a line: short gray stripes on the rail.
const openThreads = (threads: PrFiles['threads']) =>
  threads.filter((t) => !t.isResolved && !t.isOutdated && t.subject === 'line').map((t) => ({ id: t.id, path: t.path, line: t.line }));
