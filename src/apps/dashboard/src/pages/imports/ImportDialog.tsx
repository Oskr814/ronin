import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { TRACKER_KEY } from '@apps/dashboard/src/shell/state.js';
import { repoShort } from '@apps/dashboard/src/lib/format.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { ReviewRow } from './ReviewRow.js';
import { counted, importable, moved, pickOf, toggled, totals, unresolved, type Edits } from './model.js';

// The review before importing (#1292): each issue with the pull requests
// found for it, for the person to confirm or correct. Nothing is saved
// until they do.

export interface ImportWhat {
  // Its id in the dashboard: `project:12`, `<workspace>/ENG-12`, `owner/repo#12`.
  item: string;
  // What it's called: «Pagos en línea», «ENG-12».
  name: string;
  repo: string;
  tracker: string;
}

export function ImportDialog({ what, onClose, onDone }: { what: ImportWhat; onClose: () => void; onDone: () => void }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const w = useWords()(what.repo);
  const [prs, setPrs] = useState(true);
  const [edits, setEdits] = useState<Edits>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const review = useQuery({
    queryKey: ['import', what.item, prs],
    queryFn: () => ok(client.api.imports.$get({ query: { item: what.item, prs: prs ? '1' : '0' } })),
    // The one under review doesn't change while the person corrects it.
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const close = () => {
    if (!sending) onClose();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const data = review.data;
  const found = data ? totals(data, edits) : null;
  const waiting = data ? new Set(data.issues.flatMap((i) => unresolved(data, edits, i).map((p) => p.number))).size : 0;
  // The repository of the issues nothing says one for.
  const [repo, setRepo] = useState<string | null>(null);
  const chosen = repo ?? data?.repos[0] ?? what.repo;
  const place = (to: string) => {
    setRepo(to);
    if (!data) return;
    const loose = data.issues.filter((i) => importable(i) && !i.inRonin && !pickOf(i, edits).prs.length);
    setEdits(loose.reduce((all, i) => moved(all, i, to), edits));
  };

  async function send() {
    if (!data || sending) return;
    setSending(true);
    setError(null);
    try {
      const issues = data.issues.filter(importable).map((i) => ({ id: i.id, ...pickOf(i, edits) }));
      const done = await ok(client.api.imports.$post({ json: { item: what.item, prs, issues } }));
      const failed = done.failed.length ? ` ${counted(done.failed.length, w.change)} sin vincular: ${done.failed[0]!.why}` : '';
      shell.toast(`Importado: ${counted(done.issues, w.issue)} y ${counted(done.prs, w.change)}.${failed}`);
      void queryClient.invalidateQueries({ queryKey: TRACKER_KEY });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      onDone();
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      setError(`No se pudo importar: ${(e as Error).message}`);
      setSending(false);
    }
  }

  return (
    <div
      className="scrim"
      onClick={(e) => {
        if ((e.target as HTMLElement).classList.contains('scrim')) close();
      }}
    >
      <div className="dlg dlg-imp" role="dialog" aria-modal="true" aria-labelledby="imp-t">
        <h2 id="imp-t">Importar {what.name}</h2>
        <p className="help">
          Entra al tablero como está en {what.tracker}, abierto o cerrado. No se delega nada: no se trabaja en él hasta que alguien lo delegue.
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={prs}
            disabled={sending}
            onChange={(e) => {
              setPrs(e.target.checked);
              setEdits({});
              setRepo(null);
            }}
          />
          <span>
            Buscar sus {w.change.many}
            <small>Abiertos, mergeados y cerrados. Los que se abran después se vinculan solos. Sin esto, entran solo los {w.issue.many}.</small>
          </span>
        </label>
        {data && data.repos.length > 1 && (
          <label className="field">
            <span>Repositorio de lo que no tiene {w.change.many}</span>
            <select value={chosen} disabled={sending} onChange={(e) => place(e.target.value)}>
              {data.repos.map((r) => (
                <option key={r} value={r}>
                  {repoShort(r)}
                </option>
              ))}
            </select>
          </label>
        )}
        {review.isPending ? (
          <p className="imp-wait" role="status">
            {prs ? `Buscando los ${w.change.many} de cada ${w.issue.one}…` : `Leyendo ${what.tracker}…`}
          </p>
        ) : review.error ? (
          <p className="bad" role="alert">
            {review.error.message}{' '}
            <button className="btn-s" onClick={() => void review.refetch()}>
              Volver a intentar
            </button>
          </p>
        ) : data && data.issues.length ? (
          <table className="padm-t imp-t">
            <thead>
              <tr>
                <th>{capital(w.issue.one)}</th>
                <th>{capital(w.change.many)}</th>
              </tr>
            </thead>
            <tbody>
              {data.issues.map((issue) => (
                <ReviewRow
                  key={issue.id}
                  issue={issue}
                  pick={pickOf(issue, edits)}
                  unresolved={unresolved(data, edits, issue)}
                  repos={data.repos}
                  words={w}
                  searched={prs}
                  onToggle={(pr) => setEdits((had) => toggled(data, had, issue, pr))}
                  onMove={(to) => setEdits((had) => moved(had, issue, to))}
                />
              ))}
            </tbody>
          </table>
        ) : (
          <p className="imp-wait">
            {what.tracker} no tiene {w.issue.many} ahí.
          </p>
        )}
        {data?.cut && (
          <p className="help imp-note">
            Se miraron los últimos {data.cut.read} {w.change.many} de {data.cut.repos.map(repoShort).join(', ')}: puede haber anteriores sin encontrar.
          </p>
        )}
        {error && (
          <p className="bad" role="alert">
            {error}
          </p>
        )}
        <div className="foot-d">
          {found && (
            <span className="kbd-hint">
              {counted(found.issues, w.issue)} y {counted(found.prs, w.change)}
              {waiting ? `, ${waiting} por decidir` : ''}
            </span>
          )}
          <button className="btn-s primary" onClick={() => void send()} disabled={sending || !found || (!found.issues && !found.prs)}>
            {sending ? 'Importando…' : 'Importar'}
          </button>
          <button className="btn-s" onClick={close} disabled={sending}>
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
