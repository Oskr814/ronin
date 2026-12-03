// What a domain changed, for the caches another domain keeps (#832). The one
// that changes something says so here; the one with the cache listens and
// clears its own. Same process and right away, unlike the bus (bus.ts),
// which goes through Postgres to the other processes and the open pages.

export type Change =
  // The workspaces, their integrations or the GitHub App: what the tablero
  // says the installation is ready for.
  | { type: 'workspaces' }
  // The repo on GitHub, as the sidebar reads it: `wait`, the next read waits
  // for the one that starts now; `forget`, its settings changed and it's read
  // from scratch.
  | { type: 'github'; repo: string; wait?: boolean; forget?: boolean };

type Listener = (change: Change) => void;

const listeners = new Set<Listener>();

export function onChange(listener: Listener): () => void {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

export function notifyChange(change: Change): void {
  for (const listener of listeners) listener(change);
}
