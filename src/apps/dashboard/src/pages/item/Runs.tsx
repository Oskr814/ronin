import { useQuery } from '@tanstack/react-query';
import { type ItemView, showRun } from '@apps/dashboard/src/shell/hooks.js';
import { duration, money, RUN_STATE, RunDot, Since } from '@apps/dashboard/src/lib/runs.js';
import { short } from '@ui/time.js';
import { commandsKey, itemCommands } from '@apps/dashboard/src/shell/state.js';
import { type Entry, entryRun, FAILED, runEntries, runsOf, runNames } from './model.js';
import { commandName, shownCommands } from './Commands.js';
import { isPreviewRun, PREVIEW_COMMANDS } from '@apps/dashboard/src/lib/item.js';
import { SHOWN } from './components/Runs/model.js';

export { History } from './components/Runs/History.js';
export { Transcript } from './components/Runs/Transcript.js';

// An item's runs (#85): the activity line under its head, with the run going
// on, and the transcript of one of them, which is the page of what has no
// page (a release's entry in Novedades). An item with many runs shows its last few, and
// the rest in its history (#363).

const VERB: Record<string, string> = {
  Bash: 'Corrió',
  Read: 'Leyó',
  Edit: 'Editó',
  MultiEdit: 'Editó',
  Write: 'Escribió',
  NotebookEdit: 'Editó',
  Grep: 'Buscó',
  Glob: 'Buscó',
  WebFetch: 'Abrió',
  WebSearch: 'Buscó en la web',
  Task: 'Lanzó un agente',
  Agent: 'Lanzó un agente',
  TodoWrite: 'Anotó tareas',
};
const arg = (summary: unknown) => String(summary ?? '').replace(/^\$ /, '');

export function Activity({ v }: { v: ItemView }) {
  const { item } = v;
  const runs = runsOf(v);
  // The runs that answer what was asked from the tablero (#446): while their
  // request shows under the activity, it shows them, with «Ver transcripción»,
  // going on or ended — not here too.
  const { data: commands } = useQuery({ queryKey: commandsKey(item.id), queryFn: async () => itemCommands(item.id), enabled: false });
  const asked = new Set(shownCommands(commands ?? []).flatMap((c) => (c.runId ? [c.runId] : [])));
  const open = (i: number) => showRun(item.id, i, 'tx');
  if (runs.length === 0)
    return (
      <div className="activity">
        <div className="act-line">
          <span className="lbl">Actividad</span>
          <span className="m">{v.runs === null ? 'Cargando…' : 'Sin corridas de agentes en los últimos 14 días.'}</span>
        </div>
      </div>
    );
  const entries = runEntries(runs);
  // The latest run (a group of steps as one) is the line itself, or the card
  // below it; the next ones, pills that open their transcript. The ones its
  // requests show are left out (#446).
  const own = entries.filter((entry) => !entry.idx.some((i) => asked.has(runs[i].runId)));
  const first = own[0] as Entry | undefined;
  const latest = entryRun(runs, first ?? entries[0]);
  // Each kind of run once, its latest: a preview asked three times is one pill.
  const named = new Set(first ? [runNames.entryName(item, runs, first)] : []);
  const distinct = own.slice(1).filter((entry) => {
    const name = runNames.entryName(item, runs, entry);
    if (named.has(name)) return false;
    named.add(name);
    return true;
  });
  const older = distinct.slice(0, SHOWN - 1).map((entry) => {
    const run = entryRun(runs, entry);
    return (
      <button key={entry.idx[0]} className="pill" onClick={() => open(entry.idx[0])}>
        <RunDot state={run.state} />
        {runNames.entryName(item, runs, entry)}
        <span className="m">hace {short(Date.now() - Date.parse(run.endedAt ?? run.startedAt))}</span>
      </button>
    );
  });
  let summary = null;
  if (first && latest.state !== 'running') {
    const label = (RUN_STATE[latest.state] ?? RUN_STATE.error)[2];
    const facts = [
      label,
      `hace ${short(Date.now() - Date.parse(latest.endedAt ?? latest.startedAt))}`,
      latest.durationMs !== undefined ? duration(latest.durationMs) : null,
      latest.costUsd !== undefined ? money(latest.costUsd) : null,
    ]
      .filter(Boolean)
      .join(' · ');
    summary = (
      <span className="latest">
        <RunDot state={latest.state} />
        <b>{runNames.entryName(item, runs, first)}</b>
        <span className="m">{facts}</span>
      </span>
    );
  }
  const line = (
    <div className="act-line">
      <span className="lbl">Actividad</span>
      {summary}
      {older.length > 0 && <span className="pills">{older}</span>}
      <span className="sp">
        {entries.length > SHOWN ? (
          <button className="link" onClick={() => showRun(item.id, v.runIdx, 'history')}>
            Historial ({entries.length}) →
          </button>
        ) : (
          <button className="link" onClick={() => open(0)}>
            transcript →
          </button>
        )}
      </span>
    </div>
  );
  if (!first || latest.state !== 'running')
    return (
      <div className="activity">
        {line}
        {latest.state === 'error' && latest.error && <div className="last-err">{latest.error}</div>}
      </div>
    );
  // The run going on: what the agent last said and its last few steps.
  const lines = v.run?.runId === latest.runId ? v.run.lines : [];
  const said = [...lines].reverse().find((l) => l.type === 'text');
  const steps = lines.filter((l) => l.type === 'tool').slice(-4);
  return (
    <div className="activity">
      {line}
      <div className="livecard">
        <div className="top">
          <RunDot state="running" />
          <b>
            {runNames.name(item, latest)}
            {latest.sliceIndex !== undefined ? `, slice ${latest.sliceIndex + 1}` : ''}
          </b>
          <Since className="clk" at={latest.startedAt} />
          {latest.model && <span className="m">{latest.model}</span>}
        </div>
        {said && <div className="say">{String(said.text)}</div>}
        {steps.length ? (
          <ol>
            {steps.map((l, i) => (
              <li key={i}>
                <b>{VERB[String(l.name)] ?? String(l.name)}</b> <span className="arg">{arg(l.summary)}</span>
              </li>
            ))}
          </ol>
        ) : (
          <div className="m">{v.run?.runId === latest.runId ? 'Arrancando…' : 'Cargando…'}</div>
        )}
      </div>
    </div>
  );
}

// The tabs' row, on the right (#518): the run going on, or the last one if
// it failed, each opening its transcript; and the history, with what was
// asked of ronin. On the Preview tab, the preview's run going on is told by
// its card: one loader is enough (#519).
export function RunsLink({ v }: { v: ItemView }) {
  const { item } = v;
  const runs = runsOf(v);
  const { data: commands } = useQuery({ queryKey: commandsKey(item.id), queryFn: async () => itemCommands(item.id), enabled: false });
  const entries = runEntries(runs);
  if (!entries.length && !commands?.length) return null;
  const first = entries[0] as Entry | undefined;
  const latest = first && entryRun(runs, first);
  // Asked of ronin and still without its run going: queued, or starting.
  const going = commands?.find(
    (c) => (c.status === 'queued' || c.status === 'running') && !(c.runId && runs.some((run) => run.runId === c.runId && run.state === 'running')),
  );
  let chip = null;
  if (first && latest && latest.state === 'running' && !(v.doc === 'preview' && isPreviewRun(latest))) {
    chip = (
      <button className="run-l" title="Ver en vivo" onClick={() => showRun(item.id, first.idx[0], 'tx')}>
        <RunDot state="running" />
        {runNames.entryName(item, runs, first)}
        <Since className="m" at={latest.startedAt} />
      </button>
    );
  } else if (first && latest && FAILED.includes(latest.state) && latest.state !== 'usage_limit') {
    chip = (
      <button className="run-l crit" title={latest.error ?? undefined} onClick={() => showRun(item.id, first.idx[0], 'tx')}>
        <RunDot state={latest.state} />
        {runNames.entryName(item, runs, first)}
        <span className="m">{(RUN_STATE[latest.state] ?? RUN_STATE.error)[2]}</span>
      </button>
    );
  } else if (going && !(v.doc === 'preview' && PREVIEW_COMMANDS.includes(going.kind))) {
    chip = (
      <button className="run-l" onClick={() => showRun(item.id, v.runIdx, 'history')}>
        <RunDot state={going.status === 'queued' ? 'open' : 'running'} />
        {commandName(going, item.id)}
        <span className="m">{going.status === 'queued' ? 'en cola' : 'arrancando'}</span>
      </button>
    );
  }
  return (
    <>
      {chip}
      <button className="link hist-l" onClick={() => showRun(item.id, v.runIdx, 'history')}>
        Historial{entries.length ? ` (${entries.length})` : ''} →
      </button>
    </>
  );
}
