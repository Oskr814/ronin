import type { Action } from '@apps/dashboard/src/pages/item/model.js';

// The run's own way to Cancelar la corrida (#1192), where it's watched: the
// same action as the menu's, on the runs it cuts and on no other.
export function CancelRun({ runId, cancel, pick }: { runId: string; cancel?: Action; pick?: (action: Action) => void }) {
  if (!cancel?.runs?.includes(runId) || !pick) return null;

  return (
    <button type="button" className="btn-s run-cancel" title={cancel.help} onClick={() => pick(cancel)}>
      Cancelar la corrida
    </button>
  );
}
