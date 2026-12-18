import type { ItemRun } from '@apps/dashboard/src/shell/hooks.js';
import { duration } from '@apps/dashboard/src/lib/runs.js';
import { entryRun, FAILED, runEntries } from '@apps/dashboard/src/pages/item/model.js';

// How many runs (a group of steps as one) the activity line and the
// transcript's row show; the rest are in the history.
export const SHOWN = 3;

// What an item's runs add up to: how many, how many failed, and the time.
// Null without any.
export function totalsOf(runs: ItemRun[]): string | null {
  const entries = runEntries(runs);
  if (!entries.length) return null;
  const failed = entries.filter((entry) => FAILED.includes(entryRun(runs, entry).state)).length;
  const took = runs.reduce((total, run) => total + (run.durationMs ?? 0), 0);

  return [
    `${entries.length} ${entries.length === 1 ? 'corrida' : 'corridas'}`,
    failed ? `${failed} ${failed === 1 ? 'falló' : 'fallaron'}` : null,
    duration(took),
  ]
    .filter(Boolean)
    .join(' · ');
}
