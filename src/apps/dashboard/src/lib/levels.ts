// ronin's levels (#1137), as the dashboard names them: each agent account
// maps them to one of its models (platform/config/levels.ts).

export type Level = 'fast' | 'balanced' | 'advanced' | 'ultra';
export const LEVELS: readonly Level[] = ['fast', 'balanced', 'advanced', 'ultra'];

export const LEVEL_NAME: Record<Level, string> = { fast: 'Rápido', balanced: 'Equilibrado', advanced: 'Avanzado', ultra: 'Ultra' };

export const LEVEL_HELP: Record<Level, string> = {
  fast: 'Respuestas cortas, alguien esperando.',
  balanced: 'El trabajo de todos los días.',
  advanced: 'Código difícil, decisiones de diseño.',
  ultra: 'Lo más difícil. Gasta mucha cuota.',
};

export const AGENT_NAME: Record<string, string> = { claude: 'Claude', codex: 'Codex' };

export type LevelModel = { model: string; effort?: string };
export type LevelMap = Partial<Record<Level, LevelModel>>;

// What a level runs with in an account: its model and effort, an unmapped
// Ultra on Avanzado's; null when the account hasn't mapped it.
export function modelOfLevel(levels: LevelMap | undefined, level: Level): LevelModel | null {
  return levels?.[level] ?? (level === 'ultra' ? (levels?.advanced ?? null) : null);
}

// What a run went with (#1137): its model and effort, and the level they came from.
export function runModelText(run: { model?: string; effort?: string; level?: string }): string {
  if (!run.model) return '';

  const level = run.level ? LEVEL_NAME[run.level as Level] : undefined;

  return `${run.model}${run.effort ? ` · ${run.effort}` : ''}${level ? ` (${level})` : ''}`;
}

export const levelModelText = (m: LevelModel | null) => (m ? `${m.model}${m.effort ? ` · ${m.effort}` : ''}` : 'sin elegir');
