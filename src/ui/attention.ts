// What waits on a person, to act on (#1083): blocked issues, ronin's PRs
// with failing checks (it doesn't fix them on its own), ronin's PRs
// waiting for a review or a merge (the longest waiting first), the
// exploration PR and the previews that are up. Hoy's «Necesitan tu atención»
// shows it, and the workspace chat answers «¿Qué quedó trabado?» with it
// (apps/api/dashboard/chat/attention.ts): one filter, so both see the same.
// No imports: the server takes it from here too, and ui/ takes nothing of it.

export interface AttentionItem {
  kind: string;
  status: string;
  slices?: unknown[] | null;
  note?: string | null;
  pr?: { isDraft: boolean; reviewDecision?: string | null; checks: Array<{ outcome: string }> } | null;
  lastRun?: { startedAt?: string | null; endedAt?: string | null } | null;
}

// The note is the server's (domains/items/list.ts), in the change's words.
const isExploration = (i: AttentionItem) => i.kind === 'pr' && Boolean(i.note?.endsWith('de exploración abierto'));

// ronin's own PR, open and with no agent on it.
const waitsWithPr = (i: AttentionItem) => i.kind === 'issue' && Boolean(i.slices?.length) && i.status === 'waiting' && Boolean(i.pr) && !i.pr!.isDraft;

const failsChecks = (i: AttentionItem) => waitsWithPr(i) && i.pr!.checks.some((c) => c.outcome === 'failed');

const waitsOnReview = (i: AttentionItem) => waitsWithPr(i) && i.pr!.reviewDecision !== 'CHANGES_REQUESTED' && !i.pr!.checks.some((c) => c.outcome !== 'passed');

export function attention<I extends AttentionItem, P>(snap: { items: I[]; previews: P[] }, now: number) {
  const items = snap.items;
  const waitedSince = (i: I) => Date.parse(i.lastRun?.endedAt ?? i.lastRun?.startedAt ?? '') || now;
  const blocked = items.filter((i) => i.status === 'blocked');
  const longestFirst = (a: I, b: I) => waitedSince(a) - waitedSince(b);
  const failing = items.filter(failsChecks).sort(longestFirst);
  const review = items.filter(waitsOnReview).sort(longestFirst);
  const exploration = items.filter(isExploration);

  return { blocked, failing, review, exploration, previews: snap.previews, waitedSince };
}
