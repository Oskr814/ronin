import type { Diff } from './apply.js';
import type { ImportCursor, ImportResult } from './run.js';

// How a pass of the import reads, for the log (one line) and the CLI.

const short = (value: unknown) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
};

export function diffLine(d: Diff): string {
  const what =
    d.detail ??
    [d.found !== undefined ? `el modelo tenía ${short(d.found)}` : '', d.expected !== undefined ? `GitHub dice ${short(d.expected)}` : '']
      .filter(Boolean)
      .join('; ');

  return `[${d.class === 'mismatch' ? 'sin explicar' : 'GitHub cambió'}] ${d.what} ${d.ref}${what ? `: ${what}` : ''}`;
}

export function matchingLine(cursor: ImportCursor | null, now = new Date()): string {
  if (!cursor) return 'Sin pasadas todavía.';

  if (cursor.matchingSince) {
    const days = Math.floor((now.getTime() - Date.parse(cursor.matchingSince)) / 86_400_000);
    return `Coinciden desde ${cursor.matchingSince} (${days} día${days === 1 ? '' : 's'}${days >= 7 ? ': ya es una semana' : ''}).`;
  }

  return cursor.lastMismatchAt
    ? `No coinciden: la última diferencia sin explicar fue en la pasada de ${cursor.lastMismatchAt}.`
    : 'Primera pasada hecha: la próxima compara.';
}

export function summaryLine(r: ImportResult): string {
  const changed = Object.entries(r.counts)
    .filter(([table]) => table !== 'events')
    .map(([table, c]) => [table, c.created + c.updated + c.removed] as const)
    .filter(([, n]) => n > 0)
    .map(([table, n]) => `${table} ${n}`)
    .join(', ');
  const mismatches = r.diffs.filter((d) => d.class === 'mismatch').length;
  return `${r.repo}: ${r.calls} lectura(s) a GitHub, ${changed || 'nada que cambiar'}; ${r.diffs.length} diferencia(s), ${mismatches} sin explicar`;
}

export function formatSummary(r: ImportResult, now = new Date()): string {
  const lines = [
    `${r.repo} · importación al modelo${r.dryRun ? ' (prueba: no se guardó nada)' : ''}${r.firstPass ? ' · primera pasada' : ''}`,
    `Lecturas a GitHub: ${r.calls}`,
    '',
  ];

  const pad = (s: string | number, n: number) => String(s).padStart(n);
  lines.push(`${'tabla'.padEnd(20)}${pad('creadas', 9)}${pad('cambiadas', 11)}${pad('iguales', 9)}${pad('borradas', 10)}`);
  for (const [table, c] of Object.entries(r.counts).sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`${table.padEnd(20)}${pad(c.created, 9)}${pad(c.updated, 11)}${pad(c.unchanged, 9)}${pad(c.removed, 10)}`);
  }

  const mismatches = r.diffs.filter((d) => d.class === 'mismatch');
  lines.push(
    '',
    `Diferencias: ${r.diffs.length} (${mismatches.length} sin explicar, ${r.diffs.length - mismatches.length} porque GitHub cambió desde la pasada anterior)`,
  );

  // The ones without an explanation first: those are what to look at.
  for (const d of [...mismatches, ...r.diffs.filter((x) => x.class !== 'mismatch')]) lines.push(`  ${diffLine(d)}`);
  lines.push('', r.dryRun ? 'Prueba: el estado de la comparación no cambió.' : matchingLine(r.cursor, now));

  return lines.join('\n');
}
