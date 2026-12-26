import type { ItemCommand } from '@apps/dashboard/src/api.js';
import type { ItemRun, SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { groupName, typeName } from '@apps/dashboard/src/lib/runs.js';
import { type Entry, entryRun, runEntries, runNames } from '@apps/dashboard/src/pages/item/model.js';

// How many runs (a group of steps as one) the activity line shows; the rest
// are in the history.
export const SHOWN = 3;

// A run as Corridas lists it and its transcript heads it: the same for all
// of them, a preview's agents as one.
export interface ListedRun {
  entry: Entry;
  // The first of its places in the item's runs: what opens it.
  index: number;
  name: string;
  state: string;
  startedAt: string;
  durationMs?: number;
  error?: string;
  // What was asked of ronin that a preview's agents answer.
  command?: ItemCommand;
}

export function listedRuns(item: SnapshotItem, runs: ItemRun[], commands: ItemCommand[]): ListedRun[] {
  return runEntries(runs).map((entry) => {
    const run = entryRun(runs, entry);
    const grouped = Boolean(groupName(run));
    const listed: ListedRun = {
      entry,
      index: entry.idx[0]!,
      name: grouped ? runNames.name(item, run, runNames.kind) : runNames.name(item, run),
      state: run.state,
      startedAt: run.startedAt,
      ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
      ...(run.error ? { error: run.error } : {}),
    };
    const command = grouped ? commands.find((c) => entry.idx.some((i) => c.runIds.includes(runs[i]!.runId))) : undefined;

    return command ? { ...listed, ...asAsked(listed, command) } : listed;
  });
}

// A preview goes on between one agent and the next, while its app comes up,
// and may fail with all of its agents well: its command knows.
function asAsked(run: ListedRun, command: ItemCommand): Partial<ListedRun> {
  const startedAt = command.startedAt ?? run.startedAt;
  if (command.status === 'queued' || command.status === 'running') return { command, startedAt, state: 'running', durationMs: undefined, error: undefined };

  return {
    command,
    startedAt,
    ...(command.finishedAt ? { durationMs: Date.parse(command.finishedAt) - Date.parse(startedAt) } : {}),
    ...(command.status === 'failed' ? { state: run.state === 'ok' ? 'error' : run.state, error: command.error ?? run.error } : {}),
  };
}

// A piece of a run's transcript: an agent's, with its skill, or what ronin
// did without one (a try at bringing the app up).
export interface Part {
  key: string;
  name: string;
  state: string;
  startedAt: string;
  durationMs?: number;
  skill?: string;
  runId?: string;
  said?: { text: string; error: string | null };
}

const STAGE = { 'app-up': 'Levantar la aplicación' };

// In the order they happened.
export function partsOf(runs: ItemRun[], listed: ListedRun): Part[] {
  const agents = listed.entry.idx.map((i): Part => {
    const run = runs[i]!;

    return {
      key: run.runId,
      name: typeName(run.taskType),
      state: run.state,
      startedAt: run.startedAt,
      ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
      ...(run.skill ? { skill: run.skill } : {}),
      runId: run.runId,
    };
  });
  // One left open by a preview that ended isn't going on.
  const going = listed.state === 'running';
  const stages = (listed.command?.stages ?? []).map((stage): Part => ({
    key: stage.startedAt,
    name: STAGE[stage.kind],
    state: stage.error ? 'error' : stage.endedAt ? 'ok' : going ? 'running' : 'cut',
    startedAt: stage.startedAt,
    ...(stage.endedAt ? { durationMs: Date.parse(stage.endedAt) - Date.parse(stage.startedAt) } : {}),
    said: { text: stage.text, error: stage.error },
  }));

  return [...agents, ...stages].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}
