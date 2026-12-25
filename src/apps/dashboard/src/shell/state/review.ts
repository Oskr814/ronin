import type { Snapshot } from '@apps/dashboard/src/api.js';
import { sameLogin } from '@apps/dashboard/src/lib/item.js';
import { type Item, queryClient, SNAPSHOT_KEY, S, changed } from './store.js';
import { itemById, commonWordsOfSnap } from './items.js';
import { toast } from './overlays.js';
import { select } from './navigation.js';
import { refresh } from './reading.js';

// ---------- deciding, reviewing (#195, #111)
// A PR of ronin's that's ready for someone to decide: open, not a draft,
// nobody approved it yet and no agent is on it.
function awaitsDecision(item: Item) {
  const pr = item.pr;
  return Boolean(pr && S.snap?.ronin) && sameLogin(pr!.author, S.snap!.ronin) && !pr!.isDraft && pr!.reviewDecision !== 'APPROVED' && item.status !== 'running';
}

// In the sidebar's order: repo by repo, as listed. From where the page is,
// so one just decided (no longer waiting) still moves on.
export function movePr(step: 1 | -1) {
  const listed = (S.snap?.repos ?? []).flatMap((repo) => (S.snap?.items ?? []).filter((i) => i.repo === repo && i.listed && i.status !== 'blocked'));
  // A ronin PR is listed as its issue: its own page is the issue's too.
  const here = (i: Item) => i.id === S.sel || Boolean(i.pr && `${i.repo}#${i.pr.number}` === S.sel);
  const at = listed.findIndex(here);
  for (let k = 1; k <= listed.length; k++) {
    const i = listed[((at < 0 ? (step > 0 ? -1 : 0) : at) + step * k + listed.length * k) % listed.length];
    if (awaitsDecision(i) && !here(i)) return void select(i.id);
  }
  toast(`Ningún otro ${commonWordsOfSnap().change.one} del agente espera una decisión.`);
}

// An approval or a request for changes shows on the PR's chips at once,
// until a snapshot brings a read of the repo newer than the one at hand when
// it was sent (the server reads it again right after); a couple of minutes
// at most, if that read never comes.
const REVIEW_SHOWN_MS = 120_000;
const repoReadAt = (repo: string, snap = S.snap) => snap?.github?.find((g) => g.repo === repo)?.fetchedAt ?? null;

// The snapshot with the reviews sent on its PRs' chips (a new one, for the
// pages that read it), and on the items opened by their number.
export function withSentReviews(snap: Snapshot): Snapshot {
  for (const [key, sent] of Object.entries(S.revSent)) {
    if (repoReadAt(sent.repo, snap) !== sent.readAt || Date.now() - sent.at > REVIEW_SHOWN_MS) delete S.revSent[key];
  }
  const sentOn = (item: Item) => Object.values(S.revSent).find((sent) => item.repo === sent.repo && item.pr?.number === sent.pr);
  for (const item of Object.values(S.extra)) {
    const sent = sentOn(item);
    if (sent) (item.pr as { reviewDecision?: string }).reviewDecision = sent.decision;
  }
  if (!snap.items.some(sentOn)) return snap;
  return { ...snap, items: snap.items.map((item) => (sentOn(item) ? { ...item, pr: { ...item.pr!, reviewDecision: sentOn(item)!.decision } } : item)) };
}

export function reviewed(key: string, pr: number, decision: 'APPROVED' | 'CHANGES_REQUESTED') {
  const item = itemById(key);
  if (!item) return;
  S.revSent[`${item.repo}#${pr}`] = { repo: item.repo, pr, decision, readAt: repoReadAt(item.repo), at: Date.now() };
  if (S.snap) queryClient.setQueryData(SNAPSHOT_KEY, withSentReviews(S.snap));
  changed();
}

// One shown at once that GitHub didn't take (#368): the chips go back to
// what the last read said, on the next snapshot.
export function unreviewed(key: string, pr: number) {
  const item = itemById(key);
  if (!item) return;
  delete S.revSent[`${item.repo}#${pr}`];
  void refresh();
  changed();
}
