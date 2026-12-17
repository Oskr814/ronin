import type { ReactNode } from 'react';
import {
  chooseFilter,
  goHome,
  openDeploys,
  openExplorations,
  openMetrics,
  openMeetings,
  openRequests,
  queryClient,
  S,
  xplRows,
  xplToDecide,
} from '../state.js';
import { AjNav } from './AjNav.js';

// The sidebar's "en curso", from what Despliegues last read.
const depGoing = () =>
  (queryClient.getQueryData<Array<{ releases?: Array<{ deploy?: { state: string } }> }>>(['deploys']) ?? []).some((r) =>
    (r.releases ?? []).some((x) => x.deploy?.state === 'running'),
  );

// A page the sidebar goes to, or one of the two filters of its list: the
// rail shows the pages too (Rail.tsx).
interface QuickEntry {
  name: string;
  icon: ReactNode;
  // How the button is found on the page.
  data: Record<`data-${string}`, string>;
  on: boolean;
  go(): void;
  count?: ReactNode;
  filters?: true;
}

const icon = (body: ReactNode) => <svg viewBox="0 0 24 24">{body}</svg>;

export function quickEntries(): QuickEntry[] {
  const snap = S.snap!;
  // On one of these pages, with nothing else chosen.
  const at = (...pages: string[]) => pages.includes(S.page ?? '') && !S.sel && !S.filter;
  const entries: Array<QuickEntry | false> = [
    {
      name: 'Hoy',
      icon: icon(<path d="M3 12h4l3-8 4 16 3-8h4" />),
      data: { 'data-home': 'true' },
      on: !S.sel && !S.page && !S.filter,
      go: goHome,
    },
    {
      name: 'Corriendo ahora',
      icon: icon(
        <>
          <circle cx="12" cy="12" r="8" />
          <path d="M12 8v4l3 2" />
        </>,
      ),
      data: { 'data-filter': 'running' },
      on: S.filter === 'running',
      go: () => chooseFilter('running'),
      count: snap.items.filter((item) => item.status === 'running').length,
      filters: true,
    },
    {
      name: 'En cola',
      icon: icon(<path d="M4 6h16M4 12h16M4 18h10" />),
      data: { 'data-filter': 'queue' },
      on: S.filter === 'queue',
      go: () => chooseFilter('queue'),
      count: snap.runner.queue.length,
      filters: true,
    },
    Boolean(snap.portalAdmin || snap.pedidosTotal) && {
      name: 'Pedidos del portal',
      icon: icon(<path d="M5 4h14v16H5zM9 9h6M9 13h6M9 17h3" />),
      data: { 'data-portal': 'true' },
      on: at('pedidos', 'pedido'),
      go: () => openRequests(),
      count: snap.pedidos?.length || '',
    },
    snap.repos.length > 0 && {
      name: 'Reuniones',
      icon: icon(
        <>
          <path d="M4 6h16M4 12h10M4 18h7" />
          <circle cx="18" cy="16" r="3" />
        </>,
      ),
      data: { 'data-reuniones': 'true' },
      on: at('reuniones', 'reunion'),
      go: () => openMeetings(),
      count: snap.reunionesPorRevisar || '',
    },
    Boolean(snap.despliegues) && {
      name: 'Despliegues',
      icon: icon(<path d="M12 3v12M7 10l5 5 5-5M5 20h14" />),
      data: { 'data-dep-page': 'true' },
      on: at('despliegues'),
      go: () => openDeploys(),
      count: depGoing() ? 'en curso' : '',
    },
    xplRows().length > 0 && {
      name: 'Exploraciones',
      icon: icon(
        <>
          <circle cx="11" cy="11" r="6" />
          <path d="m20 20-4.5-4.5M14 8l-2 4-4 2 2-4z" />
        </>,
      ),
      data: { 'data-xpl-page': 'true' },
      on: ['exploraciones', 'exploracion'].includes(S.page ?? '') && !S.filter,
      go: () => openExplorations(),
      count: xplToDecide() || '',
    },
    Boolean(snap.access?.admin) && {
      name: 'Métricas',
      icon: icon(<path d="M4 20V10M10 20V4M16 20v-7M21 20H3" />),
      data: { 'data-mt-page': 'true' },
      on: at('metricas'),
      go: () => openMetrics(),
    },
  ];

  return entries.filter((entry) => entry !== false);
}

export function Quick() {
  if (S.page === 'ajustes') return <AjNav />;

  return (
    <div className="quick" id="quick">
      {quickEntries().map((entry) => (
        <button key={entry.name} {...entry.data} aria-pressed={entry.on} onClick={entry.go}>
          {entry.icon}
          {entry.name}
          {entry.count !== undefined && <span className="c">{entry.count}</span>}
        </button>
      ))}
    </div>
  );
}
