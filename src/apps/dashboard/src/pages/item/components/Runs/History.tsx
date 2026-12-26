import { useQuery } from '@tanstack/react-query';
import { type ItemView, showRun } from '@apps/dashboard/src/shell/hooks.js';
import { DAY_MS, dayMonth, hhmm } from '@apps/dashboard/src/lib/format.js';
import { duration, RUN_STATE, RunDot, Since, Skeleton } from '@apps/dashboard/src/lib/runs.js';
import { commandsKey, itemCommands } from '@apps/dashboard/src/shell/state.js';
import { runsOf } from '@apps/dashboard/src/pages/item/model.js';
import { type ListedRun, listedRuns } from './model.js';

// The day a run started: today, yesterday or its date.
function dayOf(iso: string): string {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(new Date(iso))) / DAY_MS);
  return days === 0 ? 'Hoy' : days === 1 ? 'Ayer' : dayMonth(iso);
}

// An item's runs, newest first and by day, all written the same: what it
// was, how it ended if not well, when and how long. Each opens its
// transcript, which has the rest. `tab`: as the item's Corridas tab; without
// it, a view of its own, for what has no such tab (shell/state/reading.ts, showRuns).
export function History({ v, tab = false }: { v: ItemView; tab?: boolean }) {
  const { item } = v;
  const { data: commands } = useQuery({ queryKey: commandsKey(item.id), queryFn: async () => itemCommands(item.id), enabled: false });
  const listed = listedRuns(item, runsOf(v), commands ?? []);
  const days: Array<[string, ListedRun[]]> = [];
  for (const run of listed) {
    const day = dayOf(run.startedAt);
    if (days.at(-1)?.[0] === day) days.at(-1)![1].push(run);
    else days.push([day, [run]]);
  }

  return (
    <>
      {!tab && item.kind !== 'other' && (
        <div className="runs">
          <button className="pill back-ficha" onClick={() => showRun(item.id, 0, 'ficha')}>
            ← Ficha
          </button>
        </div>
      )}
      <div className="hist">
        {listed.length === 0 &&
          (v.runs === null ? (
            <Skeleton kind="hist" />
          ) : (
            <div className="empty">
              <b>Sin corridas de agentes en los últimos 14 días</b>
            </div>
          ))}
        {days.map(([day, list]) => (
          <section key={day}>
            <h3>{day}</h3>
            <ol>
              {list.map((run) => (
                <li key={run.index}>
                  <Row run={run} open={() => showRun(item.id, run.index, 'tx')} />
                </li>
              ))}
            </ol>
          </section>
        ))}
        {listed.length > 0 && <p className="hnote">Se guardan las corridas de los últimos 14 días.</p>}
      </div>
    </>
  );
}

// Still while it runs: the head's chip is the one that spins (#519).
function Row({ run, open }: { run: ListedRun; open: () => void }) {
  const [, tone, label] = RUN_STATE[run.state] ?? RUN_STATE.error!;
  const going = run.state === 'running';

  return (
    <button className="hrow" onClick={open}>
      <RunDot state={run.state} still />
      <b>{run.name}</b>
      {run.state !== 'ok' && <span className={`st ${tone}`}>{going ? 'en curso' : label}</span>}
      <span className="m">
        {going ? (
          <Since at={run.startedAt} />
        ) : (
          [hhmm(run.startedAt), run.durationMs !== undefined ? duration(run.durationMs) : null].filter(Boolean).join(' · ')
        )}
      </span>
    </button>
  );
}
