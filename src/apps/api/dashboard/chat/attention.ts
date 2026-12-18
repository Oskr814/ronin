import type { Access } from '@domains/access/types.js';
import { snapshot } from '@apps/api/dashboard/items/service.js';

// What needs someone in the workspace (#1083), for «¿Qué quedó trabado?» in
// its chat: what Hoy's «Necesitan tu atención» shows that person, read from
// the same snapshot with their access. The filter is Hoy's (`attention` in
// apps/dashboard/src/pages/today/model.ts): the dashboard can't import it
// from here, so a change to one goes to the other.

type Snapshot = Awaited<ReturnType<typeof snapshot>>;
type Item = Snapshot['items'][number];

export interface AttentionEntry {
  // blocked: waits on an answer; review: ronin's PR waits on a review or a
  // merge; exploration: its PR is open; preview: one is up.
  kind: 'blocked' | 'review' | 'exploration' | 'preview';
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

export function attentionOf(snap: Pick<Snapshot, 'items' | 'previews'>, repos: string[]): AttentionEntry[] {
  const items = snap.items.filter((i) => repos.includes(i.repo));
  const waitedSince = (i: Item) => Date.parse(i.lastRun?.endedAt ?? i.lastRun?.startedAt ?? '') || Date.now();
  const blocked = items.filter((i) => i.status === 'blocked').map((i) => entry('blocked', i, i.block?.reason ?? 'ronin espera a una persona'));
  const review = items
    .filter(
      (i) =>
        i.kind === 'issue' &&
        i.slices?.length &&
        i.status === 'waiting' &&
        i.pr &&
        !i.pr.isDraft &&
        i.pr.reviewDecision !== 'CHANGES_REQUESTED' &&
        !i.pr.checks.some((c) => c.outcome !== 'passed'),
    )
    .sort((a, b) => waitedSince(a) - waitedSince(b))
    .map((i) => entry('review', i, i.pr!.reviewDecision === 'APPROVED' ? 'aprobado, falta el merge' : 'espera tu review'));
  const exploration = items
    .filter((i) => i.kind === 'pr' && Boolean(i.note?.endsWith('de exploración abierto')))
    .map((i) => entry('exploration', i, 'fichas para revisar'));
  const previews = snap.previews
    .filter((p) => repos.includes(p.repo))
    .map((p): AttentionEntry => {
      const item = items.find((i) => i.repo === p.repo && (i.number === p.prNumber || i.slices?.some((s) => s.prNumber === p.prNumber)));

      return {
        kind: 'preview',
        id: item?.id ?? null,
        title: `Preview de #${p.prNumber}`,
        why: `${p.appName} ${p.preparing ? 'preparando datos' : 'arriba'}`,
        path: item ? pathOf(item) : null,
      };
    });

  return [...blocked, ...review, ...exploration, ...previews];
}

export async function attentionFor(access: Access, login: string, repos: string[]): Promise<AttentionEntry[]> {
  return attentionOf(await snapshot(access, login), repos);
}
