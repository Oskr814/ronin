import { S, changed, queryClient } from './store.js';
import { Unauthorized, api, showLogin } from './api.js';
import { itemById, readTracker, TRACKER_KEY, trackerOfRepo, wordsOfRepo } from './items.js';
import { select } from './navigation.js';
import { refresh } from './reading.js';

// ---------- overlays
let toastTimer = 0;
const TOAST_OUT_MS = 180;
export function toast(message: string, url?: string) {
  // The newest says it all: one on top of another can't be read.
  clearTimeout(toastTimer);
  S.toast = { message, url, id: (S.toast?.id ?? 0) + 1 };
  changed();
  // It goes with a fade (the only thing that does, app.css), then it's gone.
  toastTimer = window.setTimeout(() => {
    S.toast = { ...S.toast!, leaving: true };
    changed();
    toastTimer = window.setTimeout(() => {
      S.toast = null;
      changed();
    }, TOAST_OUT_MS);
  }, 5000);
}

export function toggleKeysHelp() {
  S.keysHelp = !S.keysHelp;
  changed();
}

// A key of its own: randomUUID only exists over HTTPS or on localhost.
const dialogKey = () =>
  typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

// Opened over an issue or a pull request of the same repo (#1086): its
// description starts saying where it comes from, which ronin takes as
// context and the person can delete.
function comesFrom(repo: string): string {
  const open = itemById(S.sel);
  if (!open || open.repo !== repo || (open.kind !== 'issue' && open.kind !== 'pr')) return '';

  const w = wordsOfRepo(repo);
  const own = open.number ?? open.key;
  const ref = own === undefined ? null : open.kind === 'pr' ? w.change.ref(own) : w.issue.ref(own);

  return ref ? `Sale de ${ref}.\n\n` : '';
}

// `prefill`: what a review thread in Archivos starts it with (#458).
export function openNewIssue(repo: string, prefill: { title?: string; body?: string } = {}) {
  const apps = (S.snap?.apps as Record<string, string[]> | undefined)?.[repo] ?? [];
  S.newIssue = {
    repo,
    title: prefill.title ?? '',
    body: prefill.body ?? comesFrom(repo),
    after: 'none',
    app: apps[0] ?? '',
    instruction: '',
    run: null,
    projectId: '',
    cycleId: '',
    type: trackerOfRepo(repo)?.types?.find((t) => t.default)?.id ?? '',
    tab: 'write',
    sending: false,
    error: null,
    key: dialogKey(),
  };
  changed();
  // Where it's created is read again: the sidebar's read can be from before
  // the repo entered its workspace, or before the workspace chose its tracker.
  const opened = S.newIssue;
  void queryClient
    .fetchQuery({ queryKey: TRACKER_KEY, queryFn: readTracker, staleTime: 0 })
    .then(() => {
      if (S.newIssue !== opened) return;
      if (!opened.type) opened.type = trackerOfRepo(repo)?.types?.find((t) => t.default)?.id ?? '';
      changed();
    })
    .catch(() => {});
}

export function closeNewIssue() {
  if (S.newIssue?.sending) return;
  S.newIssue = null;
  changed();
}

export async function sendNewIssue() {
  const n = S.newIssue;
  if (!n || n.sending || !n.title.trim()) return;
  n.sending = true;
  n.error = null;
  changed();
  try {
    const command = n.after === 'spike' || n.after === 'spec';
    // In another tracker (Linear) it has a key (ENG-12), not a number.
    const created = await api<{ id: string; number?: number; key?: string; url: string }>(`/api/repos/${n.repo}/issues`, {
      method: 'POST',
      body: JSON.stringify({
        title: n.title,
        body: n.body,
        after: n.after,
        key: n.key,
        ...(command ? { app: n.app, instruction: n.instruction } : {}),
        ...(n.after === 'assign' && n.run ? { run: n.run } : {}),
        ...(n.projectId ? { projectId: n.projectId } : {}),
        ...(n.cycleId ? { cycleId: n.cycleId } : {}),
        // Only where there was a type to choose: otherwise, the tracker's default.
        ...(n.type && (trackerOfRepo(n.repo)?.types?.length ?? 0) > 1 ? { type: n.type } : {}),
      }),
    });
    S.newIssue = null;
    changed();
    // Its spec (#772): the conversation, asked for as from the issue's Acciones.
    let specError: string | null = null;
    if (n.after === 'spec') {
      const { startSpec } = await import('@apps/dashboard/src/lib/spec.js');
      await startSpec(created.id, { ...(n.app ? { app: n.app } : {}), ...(n.instruction ? { text: n.instruction } : {}) }).catch((error: unknown) => {
        specError = (error as Error).message;
      });
    }
    const synced = (n.projectId || n.cycleId) && !created.key;
    toast(
      `Listo: creaste ${wordsOfRepo(n.repo).issue.ref(created.key ?? created.number!)}${n.after === 'assign' ? ' y se lo delegaste a ronin' : n.after === 'spec' ? (specError ? `, pero no se pudo pedir el spec: ${specError}` : ' y pediste su spec: ronin te responde en el chat del issue') : command ? ` y pediste /${n.after}` : ''}.${synced ? ' El proyecto y el ciclo se le ponen en Linear apenas la sincronización lo cree allí.' : ''}`,
      created.url,
    );
    await refresh();
    void select(created.id);
  } catch (error) {
    if (error instanceof Unauthorized && showLogin(error)) return;
    n.sending = false;
    n.error = `No se pudo: ${(error as Error).message}`;
    changed();
  }
}

// Explorar ahora (pages/explorations/ExploreNow.tsx), open on its own: the
// app's page and its exploration PR's head open it.
export function openExploreNow(repo: string, app: string) {
  if (S.xnow) return;
  S.xnow = { repo, app };
  changed();
}

export function closeExploreNow() {
  if (!S.xnow) return;
  S.xnow = null;
  changed();
}
