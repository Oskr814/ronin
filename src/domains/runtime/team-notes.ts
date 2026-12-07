import type { TeamNotes } from './types.js';

// What a prototype or a reproduction leaves for the dev who decides (#406),
// besides its free-text summary: the changes, the tests (passed, or not
// run and why), what to decide before approving, and the risks. The agent
// writes them under "equipo" (plugin/skills/prototype, reproduce-error);
// older ones have only the summary.

const MAX_ITEMS = 8;
const MAX_TEXT = 400;

const line = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, MAX_TEXT) : undefined);
const lines = (value: unknown) =>
  Array.isArray(value)
    ? value
        .map(line)
        .filter((s): s is string => Boolean(s))
        .slice(0, MAX_ITEMS)
    : [];

export function parseTeamNotes(value: unknown): TeamNotes | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const tests = (Array.isArray(v.pruebas) ? v.pruebas : [])
    .flatMap((t) => {
      const text = typeof t === 'object' && t !== null ? line((t as Record<string, unknown>).texto) : undefined;
      return text ? [{ ok: (t as Record<string, unknown>).ok === true, text }] : [];
    })
    .slice(0, MAX_ITEMS);
  const notes = { changes: lines(v.cambios), tests, decide: lines(v.decidir), risks: lines(v.riesgos) };
  return Object.values(notes).some((list) => list.length) ? notes : undefined;
}
