import { lazy, type ComponentType } from 'react';

// What doesn't have to come with the dashboard when it opens (#504): the
// pages besides Hoy and an item's, and in an item, Archivos and the fichas.
// Each one is its own file (dist/public/dashboard/chunks/), asked for when
// it's first shown. So nobody waits for it either, preloadPages asks for all
// of them once the dashboard is up and the browser is idle: by the time
// someone opens Métricas or Archivos, it's there.

const loaders: Array<() => Promise<unknown>> = [];

// A component exported by name, `load`ed when it's first drawn (under a
// Suspense). A file that's gone (a deploy since the page loaded removed it)
// reloads the page once, onto the new build.
export function lazyNamed<M, K extends keyof M>(load: () => Promise<M>, name: K): M[K] {
  loaders.push(load);
  return lazy(() =>
    load().then(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (module) => ({ default: module[name] as ComponentType<any> }),
      (error: unknown) => (reloadOnce() ? new Promise<never>(() => {}) : Promise.reject(error)),
    ),
  ) as M[K];
}

const RELOADED_AT = 'ronin-chunk-reload';

// Whether it reloaded: not again within 30 s, so a file that's really gone
// shows as the page's error instead of reloading forever.
export function reloadOnce(reload = () => location.reload(), now = Date.now()): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT) ?? 0);
    if (now - last < 30_000) return false;
    sessionStorage.setItem(RELOADED_AT, String(now));
  } catch {
    return false;
  }
  reload();
  return true;
}

// Every lazy part, asked for once the browser has nothing else to do.
// Once: the shell calls it when it first shows what it read. Not in the
// tests (jsdom), whose pages load what they draw.
let preloaded = false;
export function preloadPages(): void {
  if (preloaded || navigator.userAgent.includes('jsdom')) return;
  preloaded = true;
  const idle = (fn: () => void) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 5_000 }) : setTimeout(fn, 2_000));
  idle(() => {
    for (const load of loaders) void load().catch(() => {});
  });
}
