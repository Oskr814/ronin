import { when } from '@apps/dashboard/src/lib/format.js';
import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import type { PresentationRow } from '../presentation.js';

// Above the diff while presenting: whose words they are, and whether the PR moved on.
export function TourBanner({ repo, row, stale, canAsk, redo }: { repo: string; row: PresentationRow; stale: boolean; canAsk: boolean; redo(): void }) {
  const w = useWords()(repo);
  return (
    <div className="tour-banners">
      {stale && (
        <div className="tour-banner stale">
          <span>
            Esta presentación es de <b className="mono">{row.headSha.slice(0, 7)}</b>: {w.change.the} tiene commits nuevos y algunas líneas pueden no coincidir.
          </span>
          {canAsk && (
            <button className="btn-s" onClick={redo}>
              Rehacer la presentación
            </button>
          )}
        </div>
      )}
      <div className={`tour-banner src-${row.source ?? 'reading'}`}>
        {row.source === 'run' ? (
          <span>
            <b>Contada desde las corridas que escribieron el código:</b> las decisiones y lo que se descartó son los que ronin tomó al hacerlo.
            {row.finishedAt && <span className="m"> · {when(row.finishedAt)}</span>}
          </span>
        ) : (
          <span>
            <b>Una lectura de ronin, no la del autor:</b> ronin explica lo que hace el código; las intenciones son de quien lo escribió.
            {row.finishedAt && <span className="m"> · {when(row.finishedAt)}</span>}
          </span>
        )}
      </div>
    </div>
  );
}
