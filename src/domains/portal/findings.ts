import type { Findings } from './types.js';

// What a read of a request says it found (#411), as its result brings it.

export const text = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
};

const MAX_FINDINGS = 15;

// Where the read found the change (#411): only what has a shape the
// prototype can use; nothing when none of it does.
export function parseFindings(value: unknown): Findings | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const findings: Findings = {};
  const screen = text(v.pantalla, 300);
  if (screen) findings.screen = screen;
  const endpoints = (Array.isArray(v.endpoints) ? v.endpoints : [])
    .map((e) => text(e, 200))
    .filter((e): e is string => Boolean(e))
    .slice(0, MAX_FINDINGS);
  if (endpoints.length) findings.endpoints = endpoints;
  const files = [];
  for (const item of Array.isArray(v.archivos) ? v.archivos : []) {
    if (typeof item !== 'object' || item === null) continue;
    const f = item as Record<string, unknown>;
    const path = text(f.ruta, 300);
    if (!path) continue;
    const lines = typeof f.lineas === 'number' ? String(f.lineas) : text(f.lineas, 40);
    const note = text(f.que, 300);
    files.push({ path, ...(lines ? { lines } : {}), ...(note ? { note } : {}) });
  }
  if (files.length) findings.files = files.slice(0, MAX_FINDINGS);
  return Object.keys(findings).length ? findings : undefined;
}
