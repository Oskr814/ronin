import type { ReactNode } from 'react';

export function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <details className="su-tbl">
      <summary>Ver como tabla</summary>
      <div className="mt-scroll">
        <table className="su-table">
          <thead>
            <tr>
              {head.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j}>{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
