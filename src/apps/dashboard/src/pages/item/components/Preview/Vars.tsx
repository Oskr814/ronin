import { useState } from 'react';
import { changeVars, draftProblem, hasDraft, NO_DRAFT, type VarsDraft } from '@apps/dashboard/src/lib/preview-vars.js';
import { useShell, type ItemView } from '@apps/dashboard/src/shell/hooks.js';
import { loadRuns } from '@apps/dashboard/src/shell/state.js';
import { VarsEditor } from '@apps/dashboard/src/shell/vars/VarsEditor.js';
import type { ItemCommand } from '@apps/dashboard/src/api.js';

// The variables of a preview up or paused, in its panel (#1162). Saved with
// it up, the app starts again with them, on the same URL and data.

export function Vars({ v, last }: { v: ItemView; last: ItemCommand | undefined }) {
  const shell = useShell();
  const [draft, setDraft] = useState<VarsDraft>(NO_DRAFT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restarting = last?.status === 'queued' || last?.status === 'running';
  const failed = last?.status === 'failed' ? (last.error ?? last.messages.at(-1)?.text ?? '').split('\n')[0] : null;

  const save = async () => {
    const problem = draftProblem(draft);
    if (problem) return setError(problem);

    setBusy(true);
    setError(null);
    try {
      const done = await changeVars(v.item.id, draft);
      setDraft(NO_DRAFT);
      shell.toast(done.restarting ? 'Listo: la preview se reinicia con esas variables.' : 'Listo: se usan al reanudar la preview.');
      void loadRuns(v.item.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2 className="pvt-h">Variables de entorno</h2>
      <div className="pvt-card pvt-vars">
        {restarting && <p className="pvt-note">La preview se está reiniciando con sus variables nuevas.</p>}
        {failed && (
          <p className="tot crit" role="alert">
            {failed}
          </p>
        )}
        <VarsEditor item={v.item.id} draft={draft} onChange={setDraft} disabled={busy} />
        {error && (
          <p className="tot crit" role="alert">
            {error}
          </p>
        )}
        {hasDraft(draft) && (
          <div className="pvt-acts">
            <button type="button" className="btn-s" disabled={busy} onClick={() => setDraft(NO_DRAFT)}>
              Cancelar
            </button>
            <button type="button" className="btn-s primary" disabled={busy} onClick={() => void save()}>
              {busy ? 'Guardando…' : 'Guardar'}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
