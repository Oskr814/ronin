import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Term } from '@platform/integrations/registry/vocabulary.js';
import { ProjectIcon, shortKey } from '@apps/dashboard/src/lib/projects.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { api, changed, type Item, openProject, S, select } from '../state.js';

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

// A project it found (#954): an epic, a Linear project, a milestone, a parent issue.
export interface ProjectHit {
  id: string;
  kind: string;
  term: Term;
  key: string | null;
  title: string;
  state: string;
  open: boolean;
  total: number;
  done: number;
  // How many of its issues ronin doesn't have (#1292).
  missing?: number;
}

export interface SearchGroup {
  label: string;
  tracker: string;
  repo: string;
  hits: SearchHit[];
  projects?: ProjectHit[];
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

// Opens one: its page, also of one ronin doesn't have yet, to import it (#1292).
function openHit(hit: SearchHit, repo: string) {
  const github = /#\d+$/.test(hit.item);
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
        const projects = (g.projects ?? []).filter((p) => !shown.has(p.id));
        return (
          <div key={g.label} className="trk">
            <div className="grp">
              <span>En {g.label}</span>
              <span className="n">{waiting || g.failed ? '' : hits.length + projects.length}</span>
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
            ) : hits.length || projects.length ? (
              <>
                {projects.map((p) => (
                  <button
                    key={p.id}
                    className="item trk proj"
                    data-id={p.id}
                    aria-current={S.page === 'proyecto' && S.proj === p.id}
                    onClick={() => openProject(p.id)}
                  >
                    <ProjectIcon label={capital(p.term.one)} />
                    <span className="t">{p.title}</span>
                    <span className="sub">
                      {capital(p.term.one)} · {p.key ? <span className="red">{shortKey(p.key)}</span> : null}
                      {p.key ? ', ' : ''}
                      {p.state ? `${p.state}, ` : ''}
                      {p.total} {p.total === 1 ? 'issue' : 'issues'}
                      {p.missing ? <span className="noimp">, {p.missing === p.total ? 'sin importar' : `${p.missing} sin importar`}</span> : null}
                    </span>
                  </button>
                ))}
                {hits.map((h) => (
                  <button
                    key={h.item}
                    className={`item trk${h.open ? '' : ' closed'}`}
                    data-id={h.item}
                    aria-current={S.sel === h.item}
                    onClick={() => openHit(h, repo)}
                  >
                    <span className="dot pending" aria-hidden="true" />
                    <span className="t">{h.title}</span>
                    <span className="sub">
                      <span className="red">{h.key.replace(/^.*(#\d+)$/, '$1')}</span>, {/* Before the rest: a narrow sidebar cuts the end. */}
                      {h.inRonin ? null : <span className="noimp">sin importar, </span>}
                      {h.state}, {h.assignee ? `asignado a ${h.assignee}` : 'sin asignar'}
                    </span>
                  </button>
                ))}
              </>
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
