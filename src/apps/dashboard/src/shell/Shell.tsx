import { canEdit, editSent } from '@apps/dashboard/src/lib/chat/held.js';
import { useQuery } from '@tanstack/react-query';
import { Suspense, useEffect, useState, type CSSProperties } from 'react';
import { onAnnounce } from '../lib/motion.js';
import { shellActions } from './actions.js';
import { Center, route } from './Center.js';
import { lazyNamed, preloadPages } from './lazy.js';
import { Context } from './context/Context.js';
import { chatClass, hideChat, setWideShown, toggleChat } from './state/chat.js';
import { chatItem } from './state/chat-item.js';
import { tickClocks } from './Live.js';
import { ExploreNowLayer, KeysHelp, NewIssueLayer, Relogin, Toast } from './Overlays.js';
import { Login } from './Login.js';
import { ShellContext, useShellVersion } from './hooks.js';
import { Sidebar } from './sidebar/Sidebar.js';
import { StatusBar } from './StatusBar.js';
import {
  boot,
  changed,
  closeNewIssue,
  EXPLORATIONS_KEY,
  followPath,
  movePr,
  queryClient,
  railKey,
  readExplorations,
  readSnapshot,
  S,
  SNAPSHOT_EVERY_MS,
  SNAPSHOT_KEY,
  toggleKeysHelp,
  undoRailKey,
  watchFocus,
  XPL_EVERY_MS,
  XPL_PAGE_EVERY_MS,
  xplRows,
} from './state.js';

// The dashboard (#65): the login, or the shell (the sidebar, the page, the
// right column and the status bar) with what opens on top of it. All of
// it from the API, behind ronin's own login (Login.tsx).

// The pages of the role Pedidos (#1467), read only for who has it.
const MyRequests = lazyNamed(() => import('../pages/my-requests/MyRequests.js'), 'MyRequests');

// ]p and [p, the next or the previous PR that waits on a decision, from
// anywhere: the second key of a sequence is waited for a moment. True when
// the key was one of them (or its first half). An item's page has its own
// keys first (pages/item). [ alone folds the sidebar (state/rail.ts).
const KEY_SEQ_MS = 900;
const seq = { key: null as string | null, timer: 0 };
function nextPrKey(event: KeyboardEvent) {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  const prev = seq.key;
  seq.key = null;
  clearTimeout(seq.timer);
  if ((prev === ']' || prev === '[') && event.key === 'p') {
    event.preventDefault();
    if (prev === '[') undoRailKey();
    movePr(prev === ']' ? 1 : -1);
    return true;
  }
  if (event.key === ']' || event.key === '[') {
    if (event.key === '[') railKey(event);
    seq.key = event.key;
    seq.timer = window.setTimeout(() => {
      seq.key = null;
    }, KEY_SEQ_MS);
    return true;
  }
  return false;
}

// Whose chat the right column shows (Context.tsx).
const openItem = chatItem;

function onKey(event: KeyboardEvent) {
  if (!S.booted) return;
  const typing = event.metaKey || event.ctrlKey || event.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '');
  if (event.key === '?' && !typing && !S.newIssue) {
    event.preventDefault();
    toggleKeysHelp();
    return;
  }
  if (!typing && !S.newIssue && !S.xnow && nextPrKey(event)) return;
  // . shows or hides the chat (#1078).
  if (event.key === '.' && !typing && !S.newIssue && !S.xnow && !S.keysHelp && S.snap) {
    event.preventDefault();
    toggleChat(route().wide);
    return;
  }
  // One the chat's box already took: a message back to edit it.
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  if (S.keysHelp) toggleKeysHelp();
  else if (S.newIssue) closeNewIssue();
  else if (!typing && canEdit(openItem())) void editSent(openItem());
  // The chat over the page, where it has no room of its own.
  else if (S.chat.over && S.chat.view !== 'full' && S.snap) hideChat(route().wide);
}

// An image of a comment that didn't load (lib/md.ts) goes back to being a label; an
// avatar that didn't load (Métricas) leaves its circle.
function onError(event: Event) {
  const img = event.target;
  if (img instanceof HTMLImageElement && img.dataset.label !== undefined) img.replaceWith(img.dataset.label ?? '[imagen]');
  if (img instanceof HTMLImageElement && img.classList.contains('mt-av'))
    img.replaceWith(Object.assign(document.createElement('span'), { className: 'mt-av' }));
}

// What changed on screen by itself, said to a screen reader (lib/motion.ts):
// the last thing, emptied a moment later so the same words say it again.
function Announcer() {
  const [text, setText] = useState('');
  useEffect(() => {
    let timer = 0;
    const stop = onAnnounce((said) => {
      setText(said);
      clearTimeout(timer);
      timer = window.setTimeout(() => setText(''), 4000);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, []);
  return (
    <div className="sr" aria-live="polite">
      {text}
    </div>
  );
}

// The queries whose answers the shell shows.
const SHOWN = new Set(['deploys', 'today', 'explorations', 'item']);

export function Shell() {
  useShellVersion();
  const live = S.booted && !S.login;
  // The snapshot, again every SNAPSHOT_EVERY_MS while the page is seen.
  useQuery({ queryKey: SNAPSHOT_KEY, queryFn: readSnapshot, refetchInterval: SNAPSHOT_EVERY_MS, refetchOnMount: false, enabled: live });
  // The apps' findings, more often while their pages are open: the sidebar counts them too.
  const xplPage = S.page === 'exploraciones' || S.page === 'exploracion';
  useQuery({
    queryKey: EXPLORATIONS_KEY,
    queryFn: readExplorations,
    refetchInterval: xplPage ? XPL_PAGE_EVERY_MS : XPL_EVERY_MS,
    staleTime: xplPage ? XPL_PAGE_EVERY_MS : XPL_EVERY_MS,
    enabled: live && xplRows().length > 0,
  });
  // The pages that don't come with it (#504), once it shows what it read:
  // before, they'd compete with the snapshot.
  const shown = Boolean(S.snap);
  useEffect(() => {
    if (shown) preloadPages();
  }, [shown]);
  useEffect(() => {
    void boot();
    document.addEventListener('error', onError, true);
    document.addEventListener('keydown', onKey);
    addEventListener('popstate', followPath);
    const unwatch = watchFocus();
    // The chat goes over the page in a narrow window, and beside it in a wide one.
    const narrow = typeof matchMedia === 'function' ? matchMedia('(max-width: 1180px)') : null;
    narrow?.addEventListener?.('change', changed);
    const clocks = setInterval(tickClocks, 1000);
    // What the pages read that the shell shows: a deploy going, the projects
    // of the cycles (the sidebar), the apps' findings, an item's tabs (the
    // center's width) and its runs.
    const stop = queryClient.getQueryCache().subscribe((event) => {
      const key = event.query.queryKey[0] as string;
      if (event.type === 'updated' && event.action.type === 'success' && SHOWN.has(key)) changed();
    });
    return () => {
      document.removeEventListener('error', onError, true);
      document.removeEventListener('keydown', onKey);
      removeEventListener('popstate', followPath);
      unwatch();
      narrow?.removeEventListener?.('change', changed);
      clearInterval(clocks);
      stop();
    };
  }, []);
  const at = S.booted && S.snap ? route() : null;
  setWideShown(at?.wide ?? false);

  return (
    <ShellContext.Provider value={shellActions}>
      <Login />
      {S.asker && !S.login ? (
        <Suspense fallback={null}>
          <MyRequests />
        </Suspense>
      ) : null}
      {S.asker ? null : (
        <div
          className={`shell${at?.wide ? ' wide' : ''}${S.page === 'ajustes' ? ' aj' : ''}${S.rail ? ' rail' : ''}${at ? chatClass(at.wide) : ''}`}
          id="shell"
          style={{ '--chat-w': `${S.chat.width}px` } as CSSProperties}
          data-m={S.m}
          hidden={!at || Boolean(S.login)}
        >
          {at ? (
            <>
              <Sidebar />
              <Center at={at} />
              <Context wide={at.wide} />
              <StatusBar />
            </>
          ) : null}
        </div>
      )}
      {at ? (
        <>
          <NewIssueLayer />
          <KeysHelp />
          <ExploreNowLayer />
        </>
      ) : null}
      <Toast />
      <Relogin />
      <Announcer />
    </ShellContext.Provider>
  );
}
