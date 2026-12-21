// What a workspace still needs before ronin takes work (#501), in words:
// the shell's notice and Ajustes → Workspaces say it the same way.
export type Missing = 'key' | 'code' | 'issues' | 'agent' | 'levels';

export const MISSING: Record<Missing, string> = {
  key: 'la clave de las integraciones (RONIN_CONNECTIONS_KEY en .env del servidor)',
  code: 'conectar el código',
  issues: 'elegir la integración de issues',
  agent: 'conectar un agente',
  // #1137: Rápido, Equilibrado and Avanzado of its default agent.
  levels: 'elegir el modelo de cada nivel del agente',
};

export const missingText = (missing: readonly string[]) => {
  const words = missing.map((m) => MISSING[m as Missing] ?? m);
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} y ${words[words.length - 1]}` : (words[0] ?? '');
};
