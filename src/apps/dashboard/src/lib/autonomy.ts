// The words of autonomy (#739), for Métricas → Autonomía and Ajustes →
// Workspaces → Autonomía.

export const SCOPES = ['A1', 'A2', 'A3', 'A4'] as const;
export type Scope = (typeof SCOPES)[number];
export const SCOPE_NAME: Record<Scope, string> = { A1: 'Menor', A2: 'Acotado', A3: 'Estructural', A4: 'Del equipo' };
export const scopeName = (scope: string) => SCOPE_NAME[scope as Scope] ?? scope;

export const LEVELS = ['review', 'shadow', 'tacit', 'free'] as const;
export type Level = (typeof LEVELS)[number];
export const LEVEL_NAME: Record<string, string> = { review: 'Con revisión', shadow: 'En sombra', tacit: 'Aprobación tácita', free: 'Libre' };
