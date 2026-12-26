import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { eventHub, LiveEvent } from '@platform/events/bus.js';
import type { Talk } from './dashboard/chat/view.js';

// A prototype's page with the chat of src/apps/live over it: a spec's
// (dashboard/spec-live.ts, #931) and a request's (asker-live.ts, #1467).
// The page is the prototype's HTML on the dashboard's origin: its own
// scripts never run (only the chat's loader, by its nonce), and it reaches
// nothing outside.

const HEARTBEAT_MS = 15_000;

// What the chat reads.
export interface ProtoChatView extends Talk {
  // Who looks: their messages go on the right.
  me: string;
  // They may ask for changes: the spec goes on, and they may write in its repo.
  edits: boolean;
  // What it's for ended, or was decided on: the prototype stays as it is.
  closed: boolean;
  // A change is being made, to any of the spec's prototypes: the next one waits for it.
  working: boolean;
  // `issue`: the spec's. `request`: the request's number, when it's one's.
  proto: { n: number; issue?: string; request?: number; version: number };
}

// `script`: the nonce of the only one that runs. Without it, none does.
const headers = (script?: string) => ({
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': `default-src 'none'; ${script ? `script-src 'nonce-${script}'; frame-src 'self'; ` : ''}style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
});

// The prototype's HTML with the chat's loader at its end.
export function livePage(c: Context, page: { html: string; version: number; api: string }) {
  const nonce = randomBytes(16).toString('base64');
  const tag = `<script nonce="${nonce}" src="/__ronin/loader.js" data-api="${page.api}" data-version="${page.version}" defer></script>`;
  const at = page.html.search(/<\/body>/i);
  const html = at === -1 ? `${page.html}${tag}` : `${page.html.slice(0, at)}${tag}${page.html.slice(at)}`;

  return c.body(html, 200, headers(nonce));
}

// The page alone, to look at.
export const plainPage = (c: Context, html: string) => c.body(html, 200, headers());

// What the chat shows, every time it changes. `view`: null, it's gone.
// `refresh`: also at each heartbeat, for what changes without a notice.
export function liveEvents(
  c: Context,
  live: NonNullable<ReturnType<typeof eventHub>>,
  p: { concerns: (event: LiveEvent) => boolean; view: () => Promise<ProtoChatView | null>; refresh?: boolean },
) {
  c.header('Cache-Control', 'no-store');

  return streamSSE(c, async (stream) => {
    let dirty = true;
    let wakeUp: (() => void) | null = null;
    let open = true;
    const unsubscribe = live.subscribe((event) => {
      if (!p.concerns(event)) return;
      dirty = true;
      wakeUp?.();
    });
    stream.onAbort(() => {
      open = false;
      wakeUp?.();
    });
    try {
      while (open) {
        if (dirty) {
          dirty = false;
          const view = await p.view();
          if (!view) return;
          await stream.writeSSE({ data: JSON.stringify(view) });
          continue;
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, HEARTBEAT_MS);
          wakeUp = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wakeUp = null;
        if (open && !dirty) await stream.write(': sigue\n\n');
        if (p.refresh) dirty = true;
      }
    } finally {
      unsubscribe();
    }
  });
}

// The element of the page a change points at.
export function pickOf(raw: unknown): { label: string; selector?: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const { label, selector } = raw as { label?: unknown; selector?: unknown };
  if (typeof label !== 'string' || !label.trim()) return null;

  return { label: label.slice(0, 200), ...(typeof selector === 'string' && selector ? { selector: selector.slice(0, 300) } : {}) };
}
