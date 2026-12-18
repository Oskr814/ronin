// The page around the chat (public/loader.js): it sizes and places the
// iframe, and lets the person point at an element of the app. They talk by
// postMessage, only with each other's own origin.

// The element pointed at, as the loader reads it from the app's page.
export interface Pick {
  label: string;
  selector?: string;
  component?: string;
  file?: string;
}

export interface Layout {
  open: boolean;
  left: boolean;
}

// What the page around says: an element picked, the picking cancelled, the
// page open now, or the E key pressed in the app.
export interface FromParent {
  type: string;
  pick?: Pick;
  page?: string;
}

export function toParent(message: Record<string, unknown>): void {
  window.parent.postMessage({ ronin: true, ...message }, location.origin);
}

export function fromParent(handle: (data: FromParent) => void): () => void {
  const listener = (event: MessageEvent) => {
    if (event.origin !== location.origin || !event.data?.ronin) return;

    handle(event.data as FromParent);
  };
  window.addEventListener('message', listener);

  return () => window.removeEventListener('message', listener);
}

// Open or minimized, and on which side: the same in every page of the tab.
export function keptLayout(key: string): Layout | null {
  const kept = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Layout | null;

  return kept ? { open: Boolean(kept.open), left: Boolean(kept.left) } : null;
}

export function showLayout(key: string, layout: Layout): void {
  sessionStorage.setItem(key, JSON.stringify(layout));
  toParent({ type: 'layout', open: layout.open, left: layout.left });
}
