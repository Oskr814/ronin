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

export function Quick() {
  const snap = S.snap!;
  if (S.page === 'ajustes') return <AjNav />;
  const running = snap.items.filter((item) => item.status === 'running').length;
  const queued = snap.runner.queue.length;
  const filter = (f: 'running' | 'queue') => () => chooseFilter(f);
  return (
    <div className="quick" id="quick">
      <button data-home aria-pressed={!S.sel && !S.page && !S.filter} onClick={goHome}>
        <svg viewBox="0 0 24 24">
          <path d="M3 12h4l3-8 4 16 3-8h4" />
        </svg>
        Hoy
      </button>
      <button data-filter="running" aria-pressed={S.filter === 'running'} onClick={filter('running')}>
        <svg viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="8" />
          <path d="M12 8v4l3 2" />
        </svg>
        Corriendo ahora<span className="c">{running}</span>
      </button>
      <button data-filter="queue" aria-pressed={S.filter === 'queue'} onClick={filter('queue')}>
        <svg viewBox="0 0 24 24">
          <path d="M4 6h16M4 12h16M4 18h10" />
        </svg>
        En cola<span className="c">{queued}</span>
      </button>
      {snap.portalAdmin || snap.pedidosTotal ? (
        <button data-portal aria-pressed={['pedidos', 'pedido'].includes(S.page ?? '') && !S.sel && !S.filter} onClick={() => openRequests()}>
          <svg viewBox="0 0 24 24">
            <path d="M5 4h14v16H5zM9 9h6M9 13h6M9 17h3" />
          </svg>
          Pedidos del portal<span className="c">{snap.pedidos?.length || ''}</span>
        </button>
      ) : null}
      {snap.repos.length ? (
        <button data-reuniones aria-pressed={['reuniones', 'reunion'].includes(S.page ?? '') && !S.sel && !S.filter} onClick={() => openMeetings()}>
          <svg viewBox="0 0 24 24">
            <path d="M4 6h16M4 12h10M4 18h7" />
            <circle cx="18" cy="16" r="3" />
          </svg>
          Reuniones<span className="c">{snap.reunionesPorRevisar || ''}</span>
        </button>
      ) : null}
      {snap.despliegues ? (
        <button data-dep-page aria-pressed={S.page === 'despliegues' && !S.sel && !S.filter} onClick={() => openDeploys()}>
          <svg viewBox="0 0 24 24">
            <path d="M12 3v12M7 10l5 5 5-5M5 20h14" />
          </svg>
          Despliegues<span className="c">{depGoing() ? 'en curso' : ''}</span>
        </button>
      ) : null}
      {xplRows().length ? (
        <button data-xpl-page aria-pressed={['exploraciones', 'exploracion'].includes(S.page ?? '') && !S.filter} onClick={() => openExplorations()}>
          <svg viewBox="0 0 24 24">
            <circle cx="11" cy="11" r="6" />
            <path d="m20 20-4.5-4.5M14 8l-2 4-4 2 2-4z" />
          </svg>
          Exploraciones<span className="c">{xplToDecide() || ''}</span>
        </button>
      ) : null}
      {snap.access?.admin ? (
        <button data-mt-page aria-pressed={S.page === 'metricas' && !S.sel && !S.filter} onClick={() => openMetrics()}>
          <svg viewBox="0 0 24 24">
            <path d="M4 20V10M10 20V4M16 20v-7M21 20H3" />
          </svg>
          Métricas
        </button>
      ) : null}
    </div>
  );
}
