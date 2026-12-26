import { Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { lazyNamed } from '@apps/dashboard/src/shell/lazy.js';
import { railKey, reread, shellLayer, showDoc, undoRailKey, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { ActionDialog, menuKey, type Asked } from './Actions.js';
import { decideAction, decideKey, useDecide, type DecideKind } from './Decide.js';
import type { FilesKeys } from './files/Files.js';
import { useFiles } from './files/model.js';
import type { FichaKeys } from './Fichas.js';
import type { FichaAsked } from './findingCards.js';
import { Head } from './Head.js';
import { Looking } from './components/Head/Looking.js';
import { KEY_SEQ_MS, markUnit, moveUnit } from './Keys.js';
import { useItem, type Action, type ItemPage } from './model.js';
import { Questions } from './Questions.js';
import { useReview } from './Review.js';
import { refreshFromSource } from './components/Actions/refresh.js';
import { Activity, History, RunChip, Transcript } from './Runs.js';
import { PreviewChip } from './components/Head/PreviewChip.js';
import { Notices } from './components/Item/Notices.js';
import { Tab } from './components/Item/Tab.js';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { ImportButton } from '@apps/dashboard/src/pages/imports/ImportButton.js';
import { UnsureNotice } from '@apps/dashboard/src/pages/imports/UnsureNotice.js';
import { HeadButtons, useOwnActions, usePageAction } from './components/Head/HeadButtons.js';
import { headActionsOf, type HeadAction } from './components/Head/next.js';
import { specOwnFiles } from '@apps/dashboard/src/lib/item.js';

// The dialog of a ficha's action, its own file (#504).
const FichaDialog = lazyNamed(() => import('./FichaDialog.js'), 'FichaDialog');

// An item's page (#85): an issue's or a PR's, with its head, its activity
// and its tabs (the issue, the PR, Archivos, Corridas; an exploration PR's
// Fichas and Inventario), or a run's transcript. What's read of the item
// (useItem) is in the cache the shell reads too; the page draws all of it,
// and has the keys while it's open.

// Where j/k is, per tab of an item: kept while the person is elsewhere.
const NOTHING: ReturnType<typeof headActionsOf> = { next: null, rest: [] };
let kunit: { key: string; i: number } | null = null;

export function Item({ id }: { id: string }) {
  const shell = useShell();
  const session = useSession();
  const view = useItem(id);
  // Archivos is read when shown, or when the review panel or a decision ask.
  // A spec's draft (#772) is its own Archivos: there's no pull request to
  // read. One in ronin (#1141), always.
  const draft = (Boolean(view?.item.spec) && !view?.detail?.data?.pr) || Boolean(view && specOwnFiles(view.item, view.detail?.data));
  const files = useFiles(id, view?.view === 'ficha' && view.doc === 'files' && !draft);
  const v: ItemPage | null = view && { ...view, files: files.view };
  const filesKeys = useRef<FilesKeys | null>(null);
  const [menu, setMenu] = useState(false);
  const menuFocus = useRef(false);
  const [asked, setAsked] = useState<Asked | null>(null);
  const dialogBusy = useRef(false);
  // An exploration PR's dialog (a finding's, or the whole PR's), and the
  // keys its Fichas tab takes.
  const [fasked, setFasked] = useState<FichaAsked | null>(null);
  const fichaBusy = useRef(false);
  const fichaKeys: FichaKeys = useRef(null);
  const decide = useDecide(v);
  const review = useReview(v);
  const seq = useRef<{ key: string | null; timer: number }>({ key: null, timer: 0 });

  const pick = (action: Action) => {
    setMenu(false);
    // Decided under the head: merging, with the commit on screen (Decide.tsx).
    if (action.id === 'merge' || action.id === 'approve') {
      review.close();
      decide.open(action.id);
      return;
    }
    if (action.id === 'request-changes') {
      decide.close();
      review.open('head', 'REQUEST_CHANGES');
      return;
    }

    if (action.id === 'refresh') return void refreshFromSource(id).then((said) => shell.toast(said));

    setAsked({ item: id, action });
  };
  const pageAction = usePageAction({
    review: () => {
      decide.close();
      review.open('head');
    },
    exploration: (action) => setFasked({ action }),
  });
  const pickHead = (action: HeadAction) => {
    if (action.action) return pick(action.action);
    setMenu(false);
    if (v) pageAction(v, action.id);
  };
  // What its head offers: the next step, and the rest in Acciones.
  const own = useOwnActions(v);
  const importing = Boolean(v?.detail?.data?.importable);
  const offered = v ? headActionsOf(v, { can: session.can(v.item.repo, 'acciones'), importing, own }) : NOTHING;
  const { next, rest } = offered;
  const toggleMenu = () => {
    menuFocus.current = true;
    setMenu((open) => !open);
  };

  // The menu opened from the keyboard starts on its first action; closed, on its button.
  useLayoutEffect(() => {
    if (!menuFocus.current) return;
    menuFocus.current = false;
    (menu ? document.querySelector<HTMLElement>('.menu [data-action]') : document.getElementById('act'))?.focus();
  }, [menu]);
  // The unit j/k is on, marked again after each draw.
  useLayoutEffect(() => markUnit(v?.doc ?? null, kunit, `${id}:${v?.doc ?? ''}`));

  // The keys, before the shell's (which has what it opens on top): what
  // the page takes doesn't reach the shell.
  const live = useRef({ v, menu, asked, decide, review, fasked, rest, pickHead });
  live.current = { v, menu, asked, decide, review, fasked, rest, pickHead };
  useEffect(() => {
    const navigate = (event: KeyboardEvent, v: ItemPage): boolean => {
      const prev = seq.current.key;
      seq.current.key = null;
      clearTimeout(seq.current.timer);
      if ((prev === ']' || prev === '[') && event.key === 'p') {
        event.preventDefault();
        if (prev === '[') undoRailKey();
        shell.movePr(prev === ']' ? 1 : -1);
        return true;
      }
      const wait = (key: string) => {
        seq.current.key = key;
        seq.current.timer = window.setTimeout(() => {
          seq.current.key = null;
        }, KEY_SEQ_MS);
        return true;
      };
      // [ alone folds the sidebar, as on every page.
      if (event.key === '[') railKey(event);
      if (event.key === ']' || event.key === '[') return wait(event.key);
      const d = v.detail?.data;
      if (!d || v.item.kind === 'other' || v.view !== 'ficha') return false;
      const tab = v.doc ?? '';
      const scroller = document.getElementById(tab === 'files' ? 'fdiffs' : 'doc');
      if (prev === 'g' && event.key === 'g') {
        event.preventDefault();
        scroller?.scrollTo({ top: 0 });
        return true;
      }
      if (event.key === 'g') return wait('g');
      if (event.key === 'G') {
        event.preventDefault();
        scroller?.scrollTo({ top: scroller.scrollHeight });
        return true;
      }
      if (event.key === 'd' || event.key === 'u') {
        event.preventDefault();
        scroller?.scrollBy({ top: ((event.key === 'd' ? 1 : -1) * scroller.clientHeight) / 2 });
        return true;
      }
      if (/^[1-9]$/.test(event.key) && v.tabs[Number(event.key) - 1]) {
        event.preventDefault();
        showDoc(v.item.id, v.tabs[Number(event.key) - 1][0]);
        return true;
      }
      // c: the box under the issue's or the PR's conversation.
      const box = document.getElementById('dcomment');
      if (event.key === 'c' && (tab === 'issue' || tab === 'pr') && box) {
        event.preventDefault();
        box.focus();
        return true;
      }
      if ((event.key === 'j' || event.key === 'k') && tab !== 'files' && tab !== 'fichas') {
        event.preventDefault();
        kunit = moveUnit(tab, `${v.item.id}:${tab}`, kunit, event.key === 'j' ? 1 : -1);
        return true;
      }
      return false;
    };
    const onKey = (event: KeyboardEvent) => {
      const { v, menu, asked, decide, review, fasked, rest, pickHead } = live.current;
      if (!v || document.getElementById('keys-help')) return;
      if (shellLayer()) return;
      // ronin's questions in the spec take their keys (1–N, ← →) while the focus is in them (#1219).
      if (document.activeElement?.closest('.ask.qblock')) return;
      const taken = () => event.stopPropagation();
      // A finding's dialog: Escape closes it, unless it's sending; its text has the rest.
      if (fasked) {
        if (event.key !== 'Escape') return;
        if (!fichaBusy.current) setFasked(null);
        return taken();
      }
      const typing = event.metaKey || event.ctrlKey || event.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
      const page = v.view === 'ficha';
      // An open adjustment or closing first: what's typed is for its text.
      if (!asked && decideKey(event, decide)) return taken();
      // The Actions menu: M opens it, and while it's open its keys come first.
      const free = !typing && !asked && !decide.p && !review.p;
      if (
        free &&
        menu &&
        menuKey(
          event,
          (action) => {
            const found = rest.find((a) => a.id === action);
            if (found) pickHead(found);
          },
          toggleMenu,
        )
      )
        return taken();
      if (free && !menu && event.key.toLowerCase() === 'm' && document.getElementById('act')) {
        event.preventDefault();
        toggleMenu();
        return taken();
      }
      // Archivos' r opens the review under its toolbar (#111); j and k go
      // from one file to the next, v marks it as viewed.
      const inFiles = page && v.doc === 'files';
      // A draft's; on a PR decided from the header, only to finish a review started.
      if (!typing && !asked && inFiles && (v.draftReview || v.files.pending.length > 0) && event.key === 'r') {
        event.preventDefault();
        review.open('files');
        return taken();
      }
      if (!typing && !asked && !decide.p && !menu && inFiles && ['j', 'k', 'v', 'V'].includes(event.key)) {
        event.preventDefault();
        if (event.key === 'v' || event.key === 'V') filesKeys.current?.viewed();
        else filesKeys.current?.move(event.key === 'j' ? 1 : -1);
        return taken();
      }
      // n and p go to the next finding still to resolve, or the one before (#1149); ]p and [p stay the shell's.
      if (!typing && !asked && !decide.p && !review.p && !menu && inFiles && (event.key === 'n' || event.key === 'p') && !seq.current.key) {
        event.preventDefault();
        filesKeys.current?.finding(event.key === 'n' ? 1 : -1);
        return taken();
      }
      const composing = Boolean(inFiles && filesKeys.current?.composing());
      // A and X decide (#195), when the list offers it; Enter confirms an approval or a merge.
      const deciding = !typing && !asked && !review.p && v.heads.length > 0;
      if (deciding && event.key === 'Enter' && (decide.p?.kind === 'approve' || decide.p?.kind === 'merge')) {
        event.preventDefault();
        void decide.send();
        return taken();
      }
      const kind = ({ a: 'approve', x: 'close' } as Record<string, DecideKind>)[event.key.toLowerCase()];
      if (deciding && kind && decideAction(v, kind) && !seq.current.key && !decide.p?.sending) {
        event.preventDefault();
        setMenu(false);
        review.close();
        decide.open(kind);
        return taken();
      }
      // On an exploration PR's findings: j/k go through them, a marks one as
      // looked at, c and r open its dialog (#93).
      if (page && v.doc === 'fichas' && !typing && !asked && !menu && !decide.p && ['j', 'k', 'a', 'c', 'r'].includes(event.key)) {
        event.preventDefault();
        fichaKeys.current?.(event.key);
        return taken();
      }
      // ? is the shell's (the whole dashboard's).
      if (event.key === '?') return asked && !typing ? taken() : undefined;
      if (!typing && !asked && !decide.p && !review.p && !composing && navigate(event, v)) return taken();
      if (event.key !== 'Escape') return;
      if (decide.p && !decide.p.sending) {
        decide.close();
        return taken();
      }
      if (review.p && !review.p.sending) {
        review.close();
        return taken();
      }
      // A finding's card in Archivos closes (#1149).
      if (inFiles && filesKeys.current?.closeFinding()) return taken();
      // A comment being written in Archivos closes, unless it's being sent.
      if (composing) {
        filesKeys.current?.closeComposer();
        return taken();
      }
      if (asked) {
        if (!dialogBusy.current) setAsked(null);
        return taken();
      }
      if (menu) {
        menuFocus.current = true;
        setMenu(false);
        return taken();
      }
    };
    // A click outside the review panel, the decision's dropdown or the menu closes it.
    const onClick = (event: MouseEvent) => {
      const { menu, decide, review } = live.current;
      const target = event.target as Element;
      if (review.p && !review.p.sending && target.isConnected && !target.closest('.rpanel')) {
        review.close();
        setMenu(false);
        return;
      }
      if (decide.p && !decide.p.sending && target.isConnected && !target.closest('.drop')) {
        decide.close();
        return;
      }
      if (menu) setMenu(false);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('click', onClick);
    };
  }, [shell]);

  if (!v) return null;
  if (v.view === 'history') return <History v={v} />;
  const can = session.can(v.item.repo, 'acciones');
  const cancel = can ? v.detail?.data?.actions?.find((a) => a.id === 'cancel-run') : undefined;
  const dialog = asked && (
    <ActionDialog
      key={asked.retry ? `retry:${asked.retry.error}` : 'ask'}
      v={v}
      asked={asked}
      busy={dialogBusy}
      close={() => setAsked(null)}
      reopen={(again) => {
        // Only on the item it was about: elsewhere, the toast says it.
        if (live.current.v?.item.id === again.item) setAsked(again);
      }}
    />
  );
  // Where there are no tabs to show it in; the rest have it in Corridas (Tab.tsx).
  if (v.view === 'tx' && (v.item.kind === 'other' || v.exploration))
    return (
      <>
        <Transcript v={v} cancel={cancel} pick={pick} />
        {dialog}
      </>
    );
  // Its tracker has it and ronin doesn't (#1292).
  const importIt =
    can && importing && v.detail?.data ? (
      <ImportButton
        what={{
          item: v.item.id,
          name: v.item.key ? shortKey(v.item.key) : `#${v.item.number}`,
          repo: v.item.repo,
          tracker: v.detail.data.work?.tracker ?? 'GitHub',
        }}
        onDone={() => void reread(v.item.id)}
      />
    ) : null;
  const unsure = v.detail?.data?.unsurePrs ?? [];
  const headEl = <HeadButtons v={v} next={next} rest={rest} custom={importIt} menu={menu} setMenu={setMenu} pick={pickHead} />;
  const unblock = can && Boolean(v.detail?.data?.actions?.some((a) => a.id === 'unblock'));
  const stuck = v.detail?.data?.stuckWrites ?? [];
  return (
    <>
      <Looking v={v} />
      <Head v={v} actions={headEl} decide={decide} review={review} run={<RunChip v={v} />} preview={v.preview ? <PreviewChip v={v} pick={pick} /> : null} />
      {can && stuck.length > 0 && (
        <div className="blockbar" role="status">
          <span className="why">
            <b>{v.detail?.data?.work ? 'No salió.' : 'No salió a GitHub.'}</b> {stuckText(stuck)}
          </span>
        </div>
      )}
      {unsure.length > 0 && <UnsureNotice item={v.item} prs={unsure} can={can} />}
      <Notices item={v.item} unblock={unblock} />
      {/* What has no tabs (a release's entry) keeps its activity line; the
        rest say it in the head's chip and in Corridas (#518, #1078). */}
      {v.item.kind === 'other' && <Activity v={v} />}
      <Questions key={id} v={v} />
      {v.item.kind !== 'other' && (
        <Tab v={v} files={files.q} review={review} keys={filesKeys} ask={setFasked} fichaKeys={fichaKeys} cancel={cancel} pick={pick} />
      )}
      {dialog}
      {fasked && (
        <Suspense fallback={null}>
          <FichaDialog key={`${fasked.action}:${fasked.ficha?.key ?? ''}`} v={v} asked={fasked} busy={fichaBusy} close={() => setFasked(null)} />
        </Suspense>
      )}
    </>
  );
}

// The writes about the item that didn't go out (#501, §7), and why: what
// waits behind them waits for a person.
function stuckText(stuck: Array<{ expired: boolean; writes: Array<{ what: string; error: string | null }> }>): string {
  const writes = stuck.flatMap((s) => s.writes.map((w) => `${w.what}${s.expired ? ' (no salió en un día)' : ''}${w.error ? `: ${w.error}` : ''}`));
  return `${writes.join('; ')}. Lo que venía después espera a que decidas.`;
}
