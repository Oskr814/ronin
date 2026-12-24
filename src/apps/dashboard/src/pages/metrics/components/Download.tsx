import { downloadCsv, type Cell } from '@apps/dashboard/src/lib/csv.js';

// A table of Métricas, whole, as a CSV file (#1146). Nothing to download without rows.
export function Download({ name, head, rows }: { name: string; head: string[]; rows: Cell[][] }) {
  if (!rows.length) return null;

  return (
    <div className="mt-dl">
      <button className="btn-s" onClick={() => downloadCsv(name, head, rows)}>
        Descargar CSV
      </button>
    </div>
  );
}
