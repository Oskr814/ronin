import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { type ItemView, showRun } from '@apps/dashboard/src/shell/hooks.js';
import { DAY_MS, dayMonth, hhmm, isMobile } from '@apps/dashboard/src/lib/format.js';
import { duration, Ending, money, RUN_STATE, RunDot, Since, Skeleton, Steps, typeName } from '@apps/dashboard/src/lib/runs.js';
import { short } from '@ui/time.js';
import { commandsKey, itemCommands } from '@apps/dashboard/src/shell/state.js';
import { type Entry, entryRun, FAILED, runEntries, runsOf, runNames } from './model.js';
import { CommandRow, commandName, shownCommands } from './Commands.js';
import { isPreviewRun, PREVIEW_COMMANDS } from '@apps/dashboard/src/lib/item.js';
import type { ItemCommand } from '@apps/dashboard/src/api.js';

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
// How many runs (a group of steps as one) the activity line and the
// transcript's row show; the rest are in the history.
const SHOWN = 3;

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

// One run's transcript, with the item's runs to pick another (a group's
// steps under its pill). Whoever was reading further up stays there,
// whoever was at the bottom of a run still going follows it.
export function Transcript({ v }: { v: ItemView }) {
  const { item } = v;
  const runs = runsOf(v);
  const tx = useRef<HTMLDivElement>(null);
  const shownRun = useRef<string | null>(null);
  const atBottom = useRef(true);
  const loaded = runs.length && v.run?.runId === runs[Math.min(v.runIdx, runs.length - 1)].runId ? v.run : null;
  useLayoutEffect(() => {
    const el = tx.current;
    if (!el || isMobile()) return;
    if (shownRun.current !== loaded?.runId || atBottom.current) el.scrollTop = el.scrollHeight;
    shownRun.current = loaded?.runId ?? null;
  });
  const back =
    item.kind !== 'other' ? (
      <button className="pill back-ficha" onClick={() => showRun(item.id, 0, 'ficha')}>
        ← Ficha
      </button>
    ) : null;
  if (runs.length === 0) {
    return (
      <>
        {back && <div className="runs">{back}</div>}
        <div className="tx">
          {v.runs === null ? (
            <Skeleton kind="tx" />
          ) : (
            <div className="empty">
              <b>Sin corridas de agentes en los últimos 14 días</b>
            </div>
          )}
        </div>
      </>
    );
  }
  const index = Math.min(v.runIdx, runs.length - 1);
  // A group open with its steps below: the step spins, not the group too (#519).
  const pill = (i: number, label: string, pressed: boolean, run = runs[i], still = false) => (
    <button key={i} className="pill" aria-pressed={pressed} onClick={() => showRun(item.id, i, 'tx')}>
      <RunDot state={run.state} still={still} />
      {label}
      <span className="m">
        {run.state === 'running' ? 'en curso' : `${hhmm(run.startedAt)}${run.durationMs !== undefined ? `, ${duration(run.durationMs)}` : ''}`}
      </span>
    </button>
  );
  const entries = runEntries(runs);
  const open = entries.find((entry) => entry.idx.includes(index))!;
  // The last few, and the one open if it's older.
  const shown = entries.slice(0, SHOWN);
  if (!shown.includes(open)) shown.push(open);
  return (
    <>
      <div className="runs">
        {back}
        {entries.length > SHOWN && (
          <button className="pill" onClick={() => showRun(item.id, index, 'history')}>
            Historial<span className="m">{entries.length}</span>
          </button>
        )}
        <span className="lbl">Corridas</span>
        {shown.map((entry) =>
          pill(entry.idx[0], runNames.entryName(item, runs, entry), entry === open, entryRun(runs, entry), entry === open && open.idx.length > 1),
        )}
      </div>
      {open.idx.length > 1 && (
        <div className="runs steps">
          <span className="lbl">Pasos</span>
          {[...open.idx].reverse().map((i) => pill(i, typeName(runs[i].taskType), i === index))}
        </div>
      )}
      {!loaded ? (
        <div className="tx">
          <Skeleton kind="tx" label="Cargando la corrida…" />
        </div>
      ) : (
        <>
          <div
            className="tx"
            id="tx"
            ref={tx}
            onScroll={(e) => {
              const el = e.currentTarget;
              atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 30;
            }}
          >
            <Steps lines={loaded.lines} />
            <Ending summary={loaded.summary} />
          </div>
          <div className="foot">
            {loaded.summary.state === 'running' ? (
              <>
                <span className="w">● Trabajando</span>
                <Since at={loaded.summary.startedAt} />
              </>
            ) : (
              <span>{RUN_STATE[loaded.summary.state]?.[2] ?? loaded.summary.state}</span>
            )}
            <span>{runNames.title(loaded.summary)}</span>
            <span className="r">{[loaded.summary.model, loaded.summary.worktree].filter(Boolean).join('  ')}</span>
          </div>
        </>
      )}
    </>
  );
}

// The day a run started: today, yesterday or its date.
function dayOf(iso: string): string {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(new Date(iso))) / DAY_MS);
  return days === 0 ? 'Hoy' : days === 1 ? 'Ayer' : dayMonth(iso);
}

// All of an item's runs, newest first and by day, with what they add up to;
// each opens its transcript, a group's steps unfold under it. What was asked
// of ronin from the tablero (#446) goes with its run, with what ronin
// answered, or on a row of its own if it has none (#518).
export function History({ v }: { v: ItemView }) {
  const { item } = v;
  const runs = runsOf(v);
  const { data } = useQuery({ queryKey: commandsKey(item.id), queryFn: async () => itemCommands(item.id), enabled: false });
  const commands = data ?? [];
  const [unfolded, setUnfolded] = useState<number[]>([]);
  const back =
    item.kind !== 'other' ? (
      <button className="pill back-ficha" onClick={() => showRun(item.id, 0, 'ficha')}>
        ← Ficha
      </button>
    ) : null;
  if (runs.length === 0 && commands.length === 0) {
    return (
      <>
        {back && <div className="runs">{back}</div>}
        <div className="hist">
          {v.runs === null ? (
            <Skeleton kind="hist" />
          ) : (
            <div className="empty">
              <b>Sin corridas de agentes en los últimos 14 días</b>
            </div>
          )}
        </div>
      </>
    );
  }
  const index = Math.min(v.runIdx, Math.max(0, runs.length - 1));
  const entries = runEntries(runs);
  const failed = entries.filter((entry) => FAILED.includes(entryRun(runs, entry).state)).length;
  const sum = (key: 'durationMs' | 'costUsd') => runs.reduce((total, run) => total + (run[key] ?? 0), 0);
  const cost = runs.some((run) => run.costUsd !== undefined) ? money(sum('costUsd')) : null;
  const totals = entries.length
    ? [
        `${entries.length} ${entries.length === 1 ? 'corrida' : 'corridas'}`,
        failed ? `${failed} ${failed === 1 ? 'falló' : 'fallaron'}` : null,
        duration(sum('durationMs')),
        cost,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;
  const listed = new Set(runs.map((run) => run.runId));
  const own = commands.filter((c) => !(c.runId && listed.has(c.runId)));
  const asked = (entry: Entry) => commands.filter((c) => c.runId && entry.idx.some((i) => runs[i].runId === c.runId));
  // The runs and what was asked without one, newest first.
  type Row = { at: string; entry: Entry } | { at: string; command: ItemCommand };
  const rows: Row[] = [
    ...entries.map((entry) => ({ at: entryRun(runs, entry).startedAt, entry })),
    ...own.map((command) => ({ at: command.createdAt, command })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const days: Array<[string, Row[]]> = [];
  for (const r of rows) {
    const day = dayOf(r.at);
    if (days.at(-1)?.[0] === day) days.at(-1)![1].push(r);
    else days.push([day, [r]]);
  }
  // A group's steps, unfolded: its row is the one that spins (#519).
  const row = (i: number, label: string, run: (typeof runs)[number], current: boolean, step = false) => (
    <button className="hrow" aria-current={current || undefined} onClick={() => showRun(item.id, i, 'tx')}>
      <RunDot state={run.state} still={step} />
      <b>{label}</b>
      <span className="m">
        {run.state === 'running'
          ? 'en curso'
          : [
              hhmm(run.startedAt),
              run.durationMs !== undefined ? duration(run.durationMs) : null,
              run.costUsd !== undefined ? money(run.costUsd) : null,
              run.model,
            ]
              .filter(Boolean)
              .join(' · ')}
      </span>
    </button>
  );
  return (
    <>
      <div className="runs">
        {back}
        {runs.length > 0 && (
          <button className="pill" onClick={() => showRun(item.id, index, 'tx')}>
            Transcript
          </button>
        )}
        <span className="lbl">Historial</span>
      </div>
      <div className="hist">
        {totals && <p className="htot">{totals}</p>}
        {days.map(([day, list]) => (
          <section key={day}>
            <h3>{day}</h3>
            <ol>
              {list.map((r) => {
                if ('command' in r)
                  return (
                    <li key={r.command.id} className="hcmd">
                      <CommandRow c={r.command} first repo={item.repo} run={-1} item={item.id} />
                    </li>
                  );
                const { entry } = r;
                const first = entry.idx[0];
                const open = unfolded.includes(first);
                return (
                  <li key={first}>
                    <div className="hline">
                      {row(first, runNames.entryName(item, runs, entry), entryRun(runs, entry), entry.idx.length === 1 && first === index)}
                      {entry.idx.length > 1 && (
                        <button
                          className="fold"
                          aria-expanded={open}
                          onClick={() => setUnfolded(open ? unfolded.filter((i) => i !== first) : [...unfolded, first])}
                        >
                          {entry.idx.length} pasos <span className="chev">▸</span>
                        </button>
                      )}
                    </div>
                    {asked(entry).map((c) => (
                      <div key={c.id} className="hcmd">
                        <CommandRow c={c} first repo={item.repo} run={-1} item={item.id} still nested />
                      </div>
                    ))}
                    {open && (
                      <ol>
                        {[...entry.idx].reverse().map((i) => (
                          <li key={i}>{row(i, typeName(runs[i].taskType), runs[i], i === index, true)}</li>
                        ))}
                      </ol>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
        <p className="hnote">Se guardan las corridas de los últimos 14 días.</p>
      </div>
    </>
  );
}
