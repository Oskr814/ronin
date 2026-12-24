import type { Missing } from '@platform/integrations/registry/credentials.js';

// What's left for ronin to take work (#501), as steps to follow, for
// `connections next` and what scripts/local.sh prints when it's done
// starting. In personal mode (#503) the steps say how with local.sh; on a
// team installation, with the image's CLI.
export interface Situation {
  // Whether there's a workspace: someone creates the first one, in Ajustes.
  workspace: boolean;
  // Whether it has repos: without any there's nothing to work on.
  repos?: boolean;
  missing: Missing[];
  personal: boolean;
  // Its slug, when there's more than one (#501, workspaces): the commands say it.
  slug?: string;
}

export function nextSteps({ workspace, repos = true, missing, personal, slug }: Situation): string[] {
  if (!workspace)
    return [
      'Todavía no hay un workspace: créalo en el tablero, en Ajustes → Workspaces, y en su página de GitHub conéctalo y suma tus repositorios. Después, ' +
        (personal ? '`scripts/local.sh connections` dice qué falta.' : '`node dist/apps/cli/connections.js` dice qué falta.'),
    ];

  const cli = personal ? 'scripts/local.sh connections' : 'node dist/apps/cli/connections.js';
  const flag = slug ? ` --workspace ${slug}` : '';
  const step: Record<Missing, string> = {
    key:
      'Falta RONIN_CONNECTIONS_KEY en .env' + (personal ? '.personal: scripts/local.sh la genera, vuelve a correrlo.' : ': la genera scripts/docker.sh init.'),
    code: personal
      ? 'Conecta GitHub: en el tablero, Ajustes → Workspaces → el workspace → GitHub, pega un token o crea una GitHub App.'
      : `Conecta GitHub: en el tablero, Ajustes → Workspaces → el workspace → GitHub, o \`… | ${cli} set-github-token\`.`,
    issues: `Elige la integración de issues: en el tablero, Ajustes → Workspaces → el workspace → GitHub → Usar GitHub Issues, o \`${cli} use-github-issues${flag}\`.`,
    agent: personal
      ? 'Conecta tu cuenta de Claude: corre `scripts/local.sh claude-token` y pega el token en el tablero, en Ajustes → Workspaces → el workspace → Claude (la cuenta default).'
      : 'Conecta un agente: el token de una cuenta de Claude en Ajustes → Workspaces → el workspace → Claude.',
    levels:
      'Elige qué modelo es cada nivel (Rápido, Equilibrado y Avanzado) del agente por defecto: en el tablero, Ajustes → Workspaces → el workspace → Agente y modelos.',
  };

  if (!repos)
    // GitHub first: adding a repo clones it.
    return [
      ...missing.filter((m) => m === 'code').map((m) => step[m]),
      'El workspace no tiene repositorios: súmalos en el tablero, en Ajustes → Workspaces → el workspace → GitHub → Repositorio nuevo.',
      ...missing.filter((m) => m !== 'code').map((m) => step[m]),
    ];

  if (!missing.length)
    return [
      personal
        ? 'Listo: ronin toma trabajo. Para trabajar, abre un issue en el tablero y elige Delegar (uno que ya existía pide antes Importar).'
        : 'Listo: ronin toma trabajo.',
    ];
  return missing.map((m) => step[m]);
}
