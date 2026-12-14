import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { FLASH_MS, landOn } from '@apps/dashboard/src/lib/motion.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { Activity } from './components/Meeting/Activity.js';
import { Conversation } from './components/Meeting/Conversation.js';
import { Head } from './components/Meeting/Head.js';
import { Notes } from './components/Meeting/Notes.js';
import { Now } from './components/Meeting/Now.js';
import { Proposals } from './components/Meeting/Proposals.js';
import { Runs } from './components/Meeting/Runs.js';
import { Side } from './components/Meeting/Side.js';
import { EVERY_MS } from './Meetings.js';

// A meeting's page (#62): what ronin proposes out of it, its notes, what
// happened to it and its runs. The shell routes to it (/reuniones/<n>), and
// opens it on a run when one of its runs is picked elsewhere (`run`).

type Tab = 'props' | 'notas' | 'act' | 'runs';
// What stays while the person is elsewhere, for the meeting they were on.
interface View {
  n: number;
  tab: Tab | null;
  run: string | null;
  open: Record<string, boolean>;
}

const isUnauthorized = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 401;

export function Meeting({ n, run }: { n: number; run?: string | null }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const [kept, keep] = useViewState<View | null>('meeting', null);
  const [shown, setShown] = useState<View>(() => {
    const view = kept?.n === n ? kept : { n, tab: null, run: null, open: {} };
    return run ? { ...view, tab: 'runs', run } : view;
  });
  useEffect(() => keep(shown), [shown, keep]);
  const set = (patch: Partial<View>) => setShown({ ...shown, ...patch });
  const [flash, setFlash] = useState<number | null>(null);
  const [retrying, setRetrying] = useState(false);
  const body = useRef<HTMLDivElement>(null);

  const query = useQuery({
    queryKey: ['meeting', n],
    queryFn: () => ok(client.api.meetings[':n'].$get({ param: { n: String(n) } })),
    refetchInterval: EVERY_MS,
  });
  const d = query.data;
  const runQuery = useQuery({
    queryKey: ['run', shown.run],
    queryFn: () => ok(client.api.runs[':runId'].$get({ param: { runId: shown.run! } })),
    enabled: Boolean(shown.run),
    // While it goes, read again with the meeting.
    refetchInterval: (q) => (!q.state.data || q.state.data.summary.state === 'running' ? EVERY_MS : false),
  });
  useEffect(() => {
    for (const e of [query.error, runQuery.error]) if (isUnauthorized(e)) shell.unauthorized(e.message);
  }, [query.error, runQuery.error, shell]);

  // A line the person asked to see in the notes, outlined for a moment.
  useEffect(() => {
    if (flash === null) return;
    const line = document.getElementById(`reu-l${flash}`);
    line?.scrollIntoView({ block: 'center' });
    landOn(line);
    const timer = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);

  if (!d) {
    const error = query.error && !isUnauthorized(query.error) ? query.error.message : null;
    return <div className="today pd">{error ? <p className="bad">{error}</p> : <div className="empty">Cargando…</div>}</div>;
  }

  const reload = () => queryClient.invalidateQueries({ queryKey: ['meeting', n] });
  const openRun = (runId: string) => {
    set({ tab: 'runs', run: runId });
    body.current?.scrollTo(0, 0);
  };
  const toggle = (key: string) => set({ open: { ...shown.open, [key]: !shown.open[key] } });
  const toLine = (line: number) => {
    set({ tab: 'notas' });
    setFlash(line);
  };
  const retry = async () => {
    setRetrying(true);
    try {
      await ok(client.api.meetings[':n'].retry.$post({ param: { n: String(n) } }));
      shell.toast(`Listo: ronin vuelve a leer R-${n}.`);
    } catch (e) {
      setRetrying(false);
      if (isUnauthorized(e)) return shell.unauthorized(e.message);
      shell.toast(`No se pudo: ${(e as Error).message}`);
    }
    setRetrying(false);
    await reload();
  };

  const total = d.proposals ? d.proposals.projects.length + d.proposals.issues.length + d.proposals.comments.length : 0;
  const tabs: Array<[Tab, string, number?]> = [
    ...(d.proposals ? [['props', 'Propuestas', total] as [Tab, string, number]] : []),
    ['notas', 'Notas'],
    ['act', 'Actividad'],
    ['runs', 'Corridas', d.runs.length],
  ];
  const tab = tabs.some(([k]) => k === shown.tab) ? shown.tab! : tabs[0][0];
  const cites = { open: shown.open, toggle, toLine };
  return (
    <>
      <Head d={d} />
      <div className="doctabs" role="tablist">
        {tabs.map(([k, label, c]) => (
          <button key={k} className="doctab" role="tab" aria-selected={tab === k} onClick={() => set({ tab: k })}>
            {label}
            {c ? (
              <>
                {' '}
                <span className="c">{c}</span>
              </>
            ) : null}
          </button>
        ))}
      </div>
      <div className="pd-body" ref={body}>
        <div className="pd-cols">
          <div className="pd-main">
            {tab !== 'runs' && <Now d={d} onRun={openRun} retrying={retrying} onRetry={() => void retry()} />}
            {tab === 'props' ? (
              <>
                <Proposals d={d} cites={cites} onDone={reload} />
                <Conversation d={d} onDone={reload} />
              </>
            ) : tab === 'act' ? (
              <Activity d={d} onRun={openRun} />
            ) : tab === 'runs' ? (
              <Runs
                d={d}
                open={shown.run}
                view={runQuery.data}
                error={runQuery.error && !isUnauthorized(runQuery.error) ? runQuery.error.message : null}
                onRun={openRun}
                onClose={() => set({ run: null })}
              />
            ) : (
              <Notes d={d} />
            )}
          </div>
          <Side d={d} />
        </div>
      </div>
    </>
  );
}
