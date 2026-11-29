import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { type ItemView, showRun } from '@apps/dashboard/src/shell/hooks.js';
import { DAY_MS, dayMonth, hhmm } from '@apps/dashboard/src/lib/format.js';
import { duration, money, RunDot, Skeleton, typeName } from '@apps/dashboard/src/lib/runs.js';
import { commandsKey, itemCommands } from '@apps/dashboard/src/shell/state.js';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { type Entry, entryRun, FAILED, runEntries, runsOf, runNames } from '@apps/dashboard/src/pages/item/model.js';
import { CommandRow } from '@apps/dashboard/src/pages/item/Commands.js';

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
