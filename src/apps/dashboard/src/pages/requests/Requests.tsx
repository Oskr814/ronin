import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useCommonWords, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { isMobile } from '@apps/dashboard/src/lib/format.js';
import { Skeleton } from '@apps/dashboard/src/lib/runs.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { Empty } from './components/Requests/Empty.js';
import { Filters, type Filter } from './components/Requests/Filters.js';
import { PAGE, Pager } from './components/Requests/Pager.js';
import { PortalTabs } from './components/Requests/PortalTabs.js';
import { Search } from './components/Requests/Search.js';
import { Table } from './components/Requests/Table.js';
import { CLOSED, EVERY_MS, matchesRequest, type Row } from './model.js';

// Pedidos del portal (#132): what people ask through the portal and where
// each request stands, for anyone who sees its repo. The accounts are in
// Ajustes → Usuarios (#174), for admins only.

export function Requests() {
  const shell = useShell();
  const common = useCommonWords();
  const [filter, setFilter] = useViewState<Filter>('requests.filter', 'pend');
  const [page, setPage] = useViewState('requests.page', 1);
  const [q, setQ] = useViewState('requests.q', '');
  const scroller = useRef<HTMLDivElement>(null);
  const query = useQuery({
    queryKey: ['requests'],
    queryFn: () => ok(client.api.requests.$get()).then((d) => d.requests),
    refetchInterval: EVERY_MS,
  });
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) shell.unauthorized(query.error.message);
  }, [query.error, shell]);

  const head = (
    <>
      <h1>Portal de pedidos</h1>
      <p className="lead">
        Lo que la gente pide desde el portal y en qué va cada pedido: la conversación, lo que se hizo, y el issue y {common.change.the} cuando los hay.
      </p>
      <PortalTabs />
    </>
  );
  const loaded = query.data;
  if (!loaded) {
    const error = query.error && !(query.error instanceof ApiError && query.error.status === 401) ? query.error.message : null;
    return (
      <div className="today pd">
        {head}
        {error ? <p className="bad">{error}</p> : <Skeleton kind="list" />}
      </div>
    );
  }
  const list = q.trim() ? loaded.filter((p) => matchesRequest(p, q)) : loaded;
  const groups: Record<Filter, Row[]> = {
    pend: list.filter((p) => !CLOSED.includes(p.status)),
    todos: list,
    // Prioritarios (#430): the server sends them first while open.
    prio: list.filter((p) => p.priority),
    person: list.filter((p) => p.waitsOn === 'person'),
    ronin: list.filter((p) => p.waitsOn === 'ronin'),
    team: list.filter((p) => p.waitsOn === 'team'),
    cerrados: list.filter((p) => CLOSED.includes(p.status)),
  };
  const all = groups[filter] ?? list;
  // The page, kept while the list reloads, inside it if it got shorter.
  const pages = Math.max(1, Math.ceil(all.length / PAGE));
  const cur = Math.min(Math.max(1, page), pages);
  const shown = all.slice((cur - 1) * PAGE, cur * PAGE);
  const pick = (f: Filter) => {
    setFilter(f);
    setPage(1);
  };
  const go = (n: number) => {
    setPage(n);
    if (isMobile()) scrollTo(0, 0);
    else scroller.current?.scrollTo(0, 0);
  };
  return (
    <div className="today pd" ref={scroller}>
      {head}
      <Search
        q={q}
        placeholder={`Buscar un pedido (número, título, persona, issue o ${common.change.one})`}
        change={(next) => {
          setQ(next);
          setPage(1);
        }}
      />
      <Filters filter={filter} groups={groups} pick={pick} />
      {shown.length ? <Table shown={shown} /> : <Empty loaded={loaded} list={list} q={q} filter={filter} groups={groups} setQ={setQ} pick={pick} />}
      {pages > 1 && <Pager total={all.length} pages={pages} page={cur} go={go} />}
    </div>
  );
}
