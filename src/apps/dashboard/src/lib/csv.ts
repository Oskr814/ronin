// A table as a CSV file (#1146): numbers as numbers, so a spreadsheet can
// add them up, and text that a spreadsheet would run as a formula, as text.

export type Cell = string | number | null | undefined;

const FORMULA = /^[=+\-@\t\r]/;

function cell(value: Cell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  const text = FORMULA.test(value) ? `'${value}` : value;

  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export const csvOf = (head: string[], rows: Cell[][]): string => [head, ...rows].map((row) => row.map(cell).join(',')).join('\r\n');

// Milliseconds as hours, to add up: 1.5.
export const hours = (ms: number | null | undefined): number | null => (ms === null || ms === undefined ? null : Math.round(ms / 36_000) / 100);

export function downloadCsv(name: string, head: string[], rows: Cell[][]): void {
  // The mark at the start tells a spreadsheet that it's UTF-8.
  const url = URL.createObjectURL(new Blob(['\uFEFF', csvOf(head, rows)], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
