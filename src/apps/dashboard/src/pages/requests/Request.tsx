import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { ActionsContext, type Actions } from './components/Request/actions.js';
import { Activity } from './components/Request/Activity.js';
import { Chat } from './components/Request/Chat.js';
import { GitHub } from './components/Request/GitHub.js';
import { Head } from './components/Request/Head.js';
import { Lightbox } from './components/Request/Lightbox.js';
import { Repro } from './components/Request/Repro.js';
import { Runs } from './components/Request/Runs.js';
import { Side } from './components/Request/Side.js';
import { Tabs } from './components/Request/Tabs.js';
import { Team } from './components/Request/Team.js';
import { EVERY_MS } from './model.js';

// A portal request's page (#132): its activity, its conversation, what goes
// to the team, a reported error's reproduction, its issue and PR, and its
// runs, with the request's facts beside them.

const TABS: Array<[Tab, string]> = [
  ['act', 'Actividad'],
  ['repro', 'Reproducción'],
  ['chat', 'Conversación'],
  ['team', 'Para el equipo'],
  ['gh', 'Issue'],
  ['runs', 'Corridas'],
];
type Tab = 'act' | 'repro' | 'chat' | 'team' | 'gh' | 'runs';

// What's open on it, kept while the person is elsewhere and dropped for
// another request.
interface View {
  n: number;
  tab: Tab;
  show: 'issue' | 'pr';
  run: string | null;
}

export function Request({ n, run }: { n: number; run?: string | null }) {
  const shell = useShell();
  const words = useWords();
  const fresh: View = { n, tab: 'act', show: 'issue', run: null };
  const [kept, setView] = useViewState<View>('request', fresh);
  const view = kept.n === n ? kept : fresh;
  const set = (change: Partial<View>) => setView({ ...view, ...change });
  const [zoom, setZoom] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  // A run asked for from elsewhere (Hoy's timeline), on Corridas.
  useEffect(() => {
    if (run) setView({ ...view, tab: 'runs', run });
    // Only when a run is asked for: with `view`, changing tabs would go back to Corridas.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run]);

  const query = useQuery({
    queryKey: ['request', n],
    queryFn: () => ok(client.api.requests[':n'].$get({ param: { n: String(n) } })),
    refetchInterval: EVERY_MS,
  });
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) shell.unauthorized(query.error.message);
  }, [query.error, shell]);

  const d = query.data;
  if (!d) {
    const error = query.error && !(query.error instanceof ApiError && query.error.status === 401) ? query.error.message : null;
    return <div className="today pd">{error ? <p className="bad">{error}</p> : <div className="empty">Cargando…</div>}</div>;
  }
  const w = words(d.repo);
  const actions: Actions = {
    tab: (tab) => set({ tab: tab as Tab }),
    run: (runId) => {
      set({ tab: 'runs', run: runId });
      body.current?.scrollTo(0, 0);
    },
    zoom: setZoom,
  };
  const counts: Partial<Record<Tab, number>> = { chat: d.messages.length, runs: d.runs.length, repro: d.bug?.reproductions.length };
  // Reproducción, only for a reported error; Issue, once it has one (GitHub's
  // or another tracker's, #501), and its PR with it.
  const tabs = TABS.filter(([k]) => (k !== 'repro' || d.bug) && (k !== 'gh' || d.issue || d.workItem)).map(([k, label]): [Tab, string] => [
    k,
    k === 'gh' && d.pr ? `${capital(w.issue.one)} y ${w.change.one}` : label,
  ]);
  const tab = tabs.some(([k]) => k === view.tab) ? view.tab : 'act';
  const main =
    tab === 'chat' ? (
      <Chat d={d} />
    ) : tab === 'team' ? (
      <Team d={d} />
    ) : tab === 'gh' ? (
      <GitHub d={d} show={view.show} setShow={(show) => set({ show })} />
    ) : tab === 'runs' ? (
      <Runs d={d} open={view.run} close={() => set({ run: null })} />
    ) : tab === 'repro' ? (
      <Repro d={d} />
    ) : (
      <Activity d={d} />
    );
  return (
    <ActionsContext.Provider value={actions}>
      <Head d={d} />
      <Tabs tabs={tabs} tab={tab} counts={counts} pick={(k) => set({ tab: k })} />
      <div className="pd-body" ref={body}>
        <div className="pd-cols pd-rq">
          <div className="pd-main">{main}</div>
          <Side d={d} />
        </div>
      </div>
      {zoom && <Lightbox n={d.number} file={zoom} close={() => setZoom(null)} />}
    </ActionsContext.Provider>
  );
}
