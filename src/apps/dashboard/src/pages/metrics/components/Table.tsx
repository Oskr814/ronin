import type { ReactNode } from 'react';

export function Table({ head, rows, empty }: { head: Array<[string, string?]>; rows: ReactNode[][]; empty: string }) {
  return (
    <div className="mt-scroll">
      <table className="mt-ppl mt-plain">
        <thead>
          <tr>
            {head.map(([label, cls]) => (
              <th key={label} className={cls ?? ''}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, k) => (
                  <td key={k} className={head[k][1] ?? ''}>
                    {c}
                  </td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={head.length} className="m">
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
