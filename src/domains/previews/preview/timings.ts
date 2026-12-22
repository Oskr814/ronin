import type { PreviewTimings } from '../types.js';

// Where a preview's time goes (PreviewTimings): measured as it comes up,
// kept in its state for the tablero and told in one line of the log.

// Runs `run` and hands `done` how long it took, whether it worked or not.
export async function measure<T>(run: () => Promise<T>, done: (ms: number) => void, now: () => number = Date.now): Promise<T> {
  const started = now();
  try {
    return await run();
  } finally {
    done(now() - started);
  }
}

// "850ms", "12s", "2m45s", "1h03m": short, for the log.
export function compactDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;

  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;

  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;

  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

const KIND = { start: 'al levantarla', resume: 'al reanudarla', update: 'al actualizarla' };

// The phases that happened, in order, as the log tells them. A step that
// wasn't run is left out.
export function timingsLine(t: PreviewTimings): string {
  const steps = t.steps.filter((s) => s.outcome !== 'skipped').map((s) => `${s.step} ${compactDuration(s.ms)}${s.outcome === 'failed' ? ' (falló)' : ''}`);
  const phases = [
    t.checkMs !== undefined ? `comprobación ${compactDuration(t.checkMs)}` : null,
    t.urlMs !== undefined ? `URL a los ${compactDuration(t.urlMs)}` : null,
    t.seedCatalogMs !== undefined ? `catálogo de seeds ${compactDuration(t.seedCatalogMs)}` : null,
    t.dataScriptMs !== undefined ? `script de datos ${compactDuration(t.dataScriptMs)}` : null,
    t.dataDeltaMs !== undefined ? `revisión de los commits nuevos ${compactDuration(t.dataDeltaMs)}` : null,
    t.dataAgentMs !== undefined ? `agente de datos ${compactDuration(t.dataAgentMs)}` : null,
    t.dataMs !== undefined ? `datos listos a los ${compactDuration(t.dataMs)}` : null,
  ].filter((p): p is string => p !== null);

  return `tiempos ${KIND[t.kind]}: ${[steps.length ? `pasos ${steps.join(', ')}` : 'sin pasos', ...phases].join('; ')}`;
}
