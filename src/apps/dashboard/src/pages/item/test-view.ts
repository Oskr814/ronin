import type { QueryKey } from '@tanstack/react-query';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import type { ItemDetail, ItemRun, ShownRun, SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { detailKey, runKey, runsKey, S } from '@apps/dashboard/src/shell/state.js';
import { testSnapshot } from '@apps/dashboard/src/test-shell.js';
import type { Doc } from './model.js';

// An item as the shell would have read it for a page's test: an issue of
// acme/tienda with ronin's PR moving, invented.

export const NOW = Date.parse('2026-10-21T15:00:00Z');
const iso = (minAgo: number) => new Date(NOW - minAgo * 60e3).toISOString();

export function doc(over: Partial<Doc> = {}): Doc {
  return {
    number: 41,
    title: 'Mostrar el teléfono del cliente',
    body: 'Hace falta el teléfono en la ficha.',
    author: 'ana-dev',
    createdAt: iso(600),
    url: 'https://github.com/acme/tienda/issues/41',
    state: 'OPEN',
    comments: [],
    ...over,
  };
}

type Action = NonNullable<ItemDetail['actions']>[number];

// What the item's list offers to decide a PR, merging in the menu and the rest in the head, as the server writes it (actions/decide.ts).
const HEAD: Record<string, Pick<Action, 'label' | 'help'>> = {
  approve: { label: 'Aprobar', help: 'Queda tu aprobación. ronin lo mergea cuando pasen los checks.' },
  'approve-spec': { label: 'Aprobar el spec', help: 'ronin lo mergea y empieza sus partes.' },
  'request-changes': { label: 'Pedir cambios', help: 'No se puede mergear hasta que lo apruebes o se descarte tu revisión.' },
  merge: { label: 'Mergear', help: 'Se mergea ahora, a tu nombre.' },
  'close-pr': { label: 'Cerrar', help: 'Se cierra sin mergear.' },
  'to-draft': { label: 'Volver a borrador', help: 'Deja de estar listo para review.' },
  'to-ready': { label: 'Pasar a listo para review', help: 'Deja de ser un borrador.' },
};

const PLACE: Partial<Record<Action['id'], Action['place']>> = { merge: 'menu', 'close-pr': 'state', 'to-draft': 'state', 'to-ready': 'state' };

export function headAction(id: keyof typeof HEAD & Action['id'], target = 42): Action {
  return { id, ...HEAD[id], command: id, target, preview: '', place: PLACE[id] ?? 'head', confirm: true };
}

// The head's of an open PR, like the server's list for someone who may: a
// draft has none but a spec's, which is approved as a spec.
function headsOf(pr: Doc | undefined): Action[] {
  if (!pr || pr.state !== 'OPEN') return [];
  if (/\/spec$/.test(pr.headRefName ?? '')) return [headAction('approve-spec', pr.number), headAction('close-pr', pr.number)];

  return pr.isDraft ? [] : [headAction('approve', pr.number), headAction('request-changes', pr.number), headAction('close-pr', pr.number)];
}

// One of the menu's, with where it goes and whether the chat confirms it.
export const inMenu = <T extends object>(action: T) => ({ ...action, place: 'menu' as const, confirm: true });

export function detail(over: Partial<ItemDetail> = {}): ItemDetail {
  const pr =
    'pr' in over
      ? over.pr
      : doc({
          number: 42,
          title: 'Teléfono en la ficha',
          author: 'ronin-bot',
          url: 'https://github.com/acme/tienda/pull/42',
          body: '## Qué se pidió\nEl teléfono.\n\n## Decisiones propias\nLo puse arriba.',
          mergeable: 'MERGEABLE',
          baseRefName: 'main',
          headRefName: 'ronin/41/telefono',
          isDraft: false,
          reviewDecision: '',
          decisions: [],
        });
  return {
    ref: { kind: 'issue', number: 41, pr: 42 },
    ronin: 'ronin-bot',
    roninBot: true,
    fetchedAt: iso(2),
    exploration: false,
    pedido: null,
    issue: doc(),
    ...over,
    pr,
    // An exploration's is approved from its findings.
    actions: over.actions ?? (over.exploration ? [] : headsOf(pr as Doc | undefined)),
  } as ItemDetail;
}

export function item(over: Partial<SnapshotItem> = {}): SnapshotItem {
  return {
    id: 'acme/tienda#41',
    repo: 'acme/tienda',
    number: 41,
    kind: 'issue',
    title: 'Mostrar el teléfono del cliente',
    status: 'waiting',
    runs: 0,
    listed: true,
    pr: {
      number: 42,
      title: 'Teléfono en la ficha',
      url: 'https://github.com/acme/tienda/pull/42',
      author: 'ronin-bot',
      isDraft: false,
      reviewDecision: '',
      checks: [],
    },
    ...over,
  } as SnapshotItem;
}

export interface ItemRead {
  item?: Partial<SnapshotItem>;
  // Its detail from GitHub (detail() unless said), its runs and the one shown.
  detail?: ItemDetail;
  runs?: ItemRun[];
  run?: ShownRun;
  // The tab open on its page.
  doc?: string;
  me?: string;
}

// The item in the snapshot, what was read of it in the cache (showPage's
// `data`) and the tab the shell has open on its page.
export function itemRead(read: ItemRead = {}): { id: string; snap: Snapshot; data: Array<[QueryKey, unknown]> } {
  const it = item(read.item);
  if (read.doc) S.doc[it.id] = read.doc;
  const data: Array<[QueryKey, unknown]> = [
    [detailKey(it.id), read.detail ?? detail()],
    [runsKey(it.id), read.runs ?? []],
  ];
  if (read.run) data.push([runKey(read.run.runId), { ...read.run, from: read.run.lines.length }]);
  return { id: it.id, snap: testSnapshot({ me: read.me ?? 'ana-dev', items: [it] }), data };
}
