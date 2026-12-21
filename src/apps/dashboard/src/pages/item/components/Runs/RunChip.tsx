import { useQuery } from '@tanstack/react-query';
import { type ItemView, showRun, showRuns } from '@apps/dashboard/src/shell/hooks.js';
import { RUN_STATE, RunDot, Since } from '@apps/dashboard/src/lib/runs.js';
import { commandsKey, itemCommands } from '@apps/dashboard/src/shell/state.js';
import { isPreviewRun, PREVIEW_COMMANDS } from '@apps/dashboard/src/lib/item.js';
import { checksChip, type Entry, entryRun, FAILED, runEntries, runNames, runsOf } from '@apps/dashboard/src/pages/item/model.js';
import { commandName } from '@apps/dashboard/src/pages/item/Commands.js';
import { ago } from '@ui/time.js';

// The item's runs in one chip of its head's state (#518): the one going on
// or the last one if it failed, each opening its transcript; what was asked
// of ronin and has no run yet; or how long ago the last one was, unless its
// PR's checks have a chip: that one says whether they're running. All of
// them are in Corridas. The preview's run going on is told by its own chip
// (#1082): one loader is enough (#519).
export function RunChip({ v }: { v: ItemView }) {
  const { item } = v;
  const runs = runsOf(v);
  const { data: commands } = useQuery({ queryKey: commandsKey(item.id), queryFn: async () => itemCommands(item.id), enabled: false });
  const first = runEntries(runs)[0] as Entry | undefined;
  const latest = first && entryRun(runs, first);
  const open = () => showRun(item.id, first!.idx[0], 'tx');

  if (latest?.state === 'running' && !(v.preview && isPreviewRun(latest)))
    return (
      <button className="chip run goped run-l" title="Ver en vivo" onClick={open}>
        <RunDot state="running" />
        corriendo {runNames.entryName(item, runs, first!)}
        <Since className="m" at={latest.startedAt} />
      </button>
    );
  if (latest && FAILED.includes(latest.state) && latest.state !== 'usage_limit')
    return (
      <button className="chip crit goped run-l" title={latest.error ?? undefined} onClick={open}>
        <RunDot state={latest.state} />
        {runNames.entryName(item, runs, first!)}
        <span className="m">{(RUN_STATE[latest.state] ?? RUN_STATE.error)[2]}</span>
      </button>
    );

  // Asked of ronin and still without its run going: queued, or starting.
  const going = commands?.find(
    (c) => (c.status === 'queued' || c.status === 'running') && !(c.runId && runs.some((run) => run.runId === c.runId && run.state === 'running')),
  );
  if (going)
    return v.preview && PREVIEW_COMMANDS.includes(going.kind) ? null : (
      <button className="chip run goped run-l" onClick={() => showRuns(item.id)}>
        <RunDot state={going.status === 'queued' ? 'open' : 'running'} />
        {commandName(going, item.id)}
        <span className="m">{going.status === 'queued' ? 'en cola' : 'arrancando'}</span>
      </button>
    );
  if (!latest || latest.state === 'running' || checksChip(item.pr?.checks)) return null;

  return (
    <button
      className="chip plain goped run-l"
      title={`${runNames.entryName(item, runs, first!)}: ${(RUN_STATE[latest.state] ?? RUN_STATE.error)[2]}`}
      onClick={() => showRuns(item.id)}
    >
      última corrida {ago(latest.endedAt ?? latest.startedAt)}
    </button>
  );
}
