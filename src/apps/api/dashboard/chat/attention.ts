import type { Access } from '@domains/access/types.js';
import { snapshot } from '@apps/api/dashboard/items/service.js';
import { attention } from '@ui/attention.js';

// What needs someone in the workspace (#1083), for «¿Qué quedó trabado?» in
// its chat: what Hoy's «Necesitan tu atención» shows that person, read from
// the same snapshot with their access and the same filter (ui/attention.ts).

type Snapshot = Awaited<ReturnType<typeof snapshot>>;
type Item = Snapshot['items'][number];

export interface AttentionEntry {
  // blocked: waits on an answer; failing: its PR's checks fail; review: ronin's PR waits on a review or a
  // merge; exploration: its PR is open; preview: one is up.
  kind: 'blocked' | 'failing' | 'review' | 'exploration' | 'preview';
  id: string | null;
  title: string;
  // Why, as Hoy says it.
  why: string;
  // Where it opens in the dashboard.
  path: string | null;
}

const GITHUB_ID = /^([\w.-]+\/[\w.-]+)#(\d+)$/;

// As the dashboard's itemPath: GitHub's paths, and a tracker's work under its workspace.
function pathOf(item: Item): string {
  const ref = GITHUB_ID.exec(item.id);
  if (ref) return `/${ref[1]}/${item.kind === 'pr' ? 'pull' : 'issues'}/${ref[2]}`;

  const slash = item.id.indexOf('/');
  const withPr = Boolean(item.pr || item.prs?.length || item.slices?.some((s) => s.prNumber));

  return `/${item.id.slice(0, slash)}/${withPr ? 'pulls' : 'issues'}/${item.id.slice(slash + 1)}`;
}

const entry = (kind: AttentionEntry['kind'], item: Item, why: string): AttentionEntry => ({ kind, id: item.id, title: item.title, why, path: pathOf(item) });

export function attentionOf(snap: Pick<Snapshot, 'items' | 'previews'>, repos: string[], now = Date.now()): AttentionEntry[] {
  const items = snap.items.filter((i) => repos.includes(i.repo));
  const found = attention({ items, previews: snap.previews.filter((p) => repos.includes(p.repo)) }, now);
  const blocked = found.blocked.map((i) => entry('blocked', i, i.block?.reason ?? 'Espera a una persona'));
  const failing = found.failing.map((i) => entry('failing', i, 'checks fallando'));
  const review = found.review.map((i) => entry('review', i, i.pr!.reviewDecision === 'APPROVED' ? 'aprobado, falta el merge' : 'espera tu review'));
  const exploration = found.exploration.map((i) => entry('exploration', i, 'fichas para revisar'));
  const previews = found.previews.map((p): AttentionEntry => {
    const item = items.find((i) => i.repo === p.repo && (i.number === p.prNumber || i.slices?.some((s) => s.prNumber === p.prNumber)));

    return {
      kind: 'preview',
      id: item?.id ?? null,
      title: `Preview de #${p.prNumber}`,
      why: `${p.appName} ${p.preparing ? 'preparando datos' : 'arriba'}`,
      path: item ? pathOf(item) : null,
    };
  });

  return [...blocked, ...failing, ...review, ...exploration, ...previews];
}

export async function attentionFor(access: Access, login: string, repos: string[]): Promise<AttentionEntry[]> {
  return attentionOf(await snapshot(access, login), repos);
}
