// The skills of ronin a person may use from the chat (#1079), by where the
// conversation is: a change with its open branch, or an issue that has none
// yet. They're written for a run, so the turn tells the agent what's
// different here (skillText). The ones that change the branch (`changes`)
// run only in Cambiar, and leave their commit unsent, as any change from
// the chat does.

export interface ChatSkill {
  name: string;
  description: string;
  changes: boolean;
}

export type SkillPlace = 'change' | 'issue' | 'workspace';

const SKILLS: Record<SkillPlace, ChatSkill[]> = {
  change: [
    { name: 'review-pr', description: 'Revisar el cambio', changes: false },
    { name: 'present-pr', description: 'Presentar el cambio y cómo probarlo', changes: false },
    { name: 'fix-findings', description: 'Corregir lo que encontró la review', changes: true },
    { name: 'fix-ci', description: 'Arreglar los checks que fallan', changes: true },
  ],
  issue: [
    { name: 'plan-slices', description: 'Planear el issue en slices', changes: false },
    { name: 'spike', description: 'Investigar antes de decidir', changes: false },
  ],
  // Issues that start here (#1083): ronin proposes them on a card.
  workspace: [{ name: 'open-issue', description: 'Abrir issues', changes: false }],
};

// Where it is: with an open branch, its change's; an item without one, its issue's.
export const skillPlace = (kind: 'item' | 'workspace', branch: string | null): SkillPlace =>
  kind === 'workspace' ? 'workspace' : branch !== null ? 'change' : 'issue';

export const skillsFor = (place: SkillPlace): ChatSkill[] => SKILLS[place];

export const chatSkill = (name: string): ChatSkill | undefined =>
  Object.values(SKILLS)
    .flat()
    .find((s) => s.name === name);

// What the agent is told with the message that asks for a skill.
export function skillText(name: string, changes: boolean): string {
  return [
    `Quien te escribe pidió la skill ronin:${name}: úsala para responder este mensaje.`,
    'La skill está escrita para una corrida de ronin: aquí no hay un archivo de salida ni un JSON que devolver, y lo que la corrida te daría lo tienes en esta conversación o en tu carpeta.',
    changes
      ? 'Responde en texto lo que hiciste. Cambia los archivos de tu carpeta y nada más: ronin hace el commit al terminar tu respuesta, sin enviarlo; no hagas push ni actúes en GitHub.'
      : 'Responde en texto, sin publicar nada: lo que la skill dejaría en GitHub, déjalo en tu respuesta.',
  ].join(' ');
}
