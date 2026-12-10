import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, changed, type Item, S, select } from '../state.js';

// What each workspace's tracker finds for the sidebar's search (#501, step
// 3): the sidebar lists ronin's and what's assigned, and searching asks the
// tracker for the rest. Its group goes under its repo's, below what the
// sidebar already had.

export interface SearchHit {
  item: string;
  key: string;
  title: string;
  url: string;
  open: boolean;
  state: string;
  assignee: string | null;
  inRonin: boolean;
}

export interface SearchGroup {
  label: string;
  tracker: string;
  repo: string;
  hits: SearchHit[];
  more: boolean;
  failed?: true;
}

// The tracker is asked once the person stops typing for this long.
const WAIT_MS = 300;

export const asksTracker = (q: string) => q.length >= 2 || /^#?\d+$/.test(q);

// The search as typed, once it stopped changing; and the tracker's answer.
export function useTrackerSearch(q: string) {
  const [asked, setAsked] = useState(q);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(q), WAIT_MS);
    return () => clearTimeout(timer);
  }, [q]);
  const query = useQuery({
    queryKey: ['search', asked],
    queryFn: () => api<{ groups: SearchGroup[] }>(`/api/search?q=${encodeURIComponent(asked)}`),
    enabled: asksTracker(asked),
    staleTime: 30_000,
  });

  return { groups: query.data?.groups ?? [], waiting: asksTracker(q) && (asked !== q || query.isFetching), retry: () => void query.refetch() };
}

// Opens one: its page in ronin, or in the tracker one ronin can't open (closed and never ronin's).
function openHit(hit: SearchHit, repo: string) {
  const github = /#\d+$/.test(hit.item);
  if (!hit.open && !hit.inRonin && !github) return void window.open(hit.url, '_blank', 'noopener');
  if (!github && !S.extra[hit.item]) {
    S.extra[hit.item] = {
      id: hit.item,
      repo,
      key: hit.key,
      kind: 'issue',
      title: hit.title,
      url: hit.url,
      status: 'open',
      runs: 0,
      listed: false,
    } as unknown as Item;
    changed();
  }

  void select(hit.item);
}

// One repo's groups: `shown`, the ids the sidebar already lists; `first`,
// the sidebar's first repo, where it says it's asking before any answer.
export function TrackerResults({
  repo,
  first,
  groups,
  waiting,
  retry,
  shown,
}: {
  repo: string;
  first: boolean;
  groups: SearchGroup[];
  waiting: boolean;
  retry: () => void;
  shown: Set<string>;
}) {
  const mine = groups.filter((g) => g.repo === repo);
  if (!mine.length && !(waiting && first && !groups.length)) return null;
  // Before the first answer: the one line that says it's asking.
  if (!mine.length)
    return (
      <div className="grp-empty trk-wait">
        <span className="dot live" aria-hidden="true" />
        Buscando…
      </div>
    );

  return (
    <>
      {mine.map((g) => {
        const hits = g.hits.filter((h) => !shown.has(h.item));
        return (
          <div key={g.label} className="trk">
            <div className="grp">
              <span>En {g.label}</span>
              <span className="n">{waiting || g.failed ? '' : hits.length}</span>
            </div>
            {waiting ? (
              <div className="grp-empty trk-wait">
                <span className="dot live" aria-hidden="true" />
                Buscando en {g.tracker}…
              </div>
            ) : g.failed ? (
              <div className="grp-empty">
                No se pudo buscar en {g.tracker}.{' '}
                <button className="btn-s" onClick={retry}>
                  Volver a intentar
                </button>
              </div>
            ) : hits.length ? (
              hits.map((h) => (
                <button
                  key={h.item}
                  className={`item trk${h.open ? '' : ' closed'}`}
                  data-id={h.item}
                  aria-current={S.sel === h.item}
                  title={!h.open && !h.inRonin && !/#\d+$/.test(h.item) ? `Abrir en ${g.tracker}` : undefined}
                  onClick={() => openHit(h, repo)}
                >
                  <span className="dot pending" aria-hidden="true" />
                  <span className="t">{h.title}</span>
                  <span className="sub">
                    <span className="red">{h.key.replace(/^.*(#\d+)$/, '$1')}</span>, {h.state}, {h.assignee ? `asignado a ${h.assignee}` : 'sin asignar'}
                  </span>
                </button>
              ))
            ) : (
              <div className="grp-empty">{g.tracker} no encontró otro.</div>
            )}
            {!waiting && g.more ? <div className="grp-empty">Hay más: escribe algo más preciso.</div> : null}
          </div>
        );
      })}
    </>
  );
}
