import type { PrFile } from '@platform/github/github.js';
import type { StoredQuestion } from './store.js';

// What the companion is told (#898, part 2): who it is, on its first
// message, and each question with the lines it's about.

const MAX_PATCH = 8000;
const MAX_DIFF = 80_000;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n… (recortado)` : text);

export interface Opening {
  repo: string;
  pr: number;
  branch: string;
  // The branch's session goes on (a copy of it): the agent already knows
  // the change. Without one, it reads the PR's diff first.
  resumed: boolean;
  files: PrFile[];
}

// Before the first question of the process.
export function opening(o: Opening): string {
  const who = `Eres ronin, el compañero del pull request #${o.pr} (rama ${o.branch}) de ${o.repo}. Desde aquí, quienes revisan el pull request te preguntan sobre líneas que seleccionan en su diff, una pregunta por mensaje. Respondes sin cambiar archivos: solo lees el clon de la rama.`;
  if (o.resumed) return `${who} Esta conversación sigue a la tuya sobre el cambio, en una copia: lo que respondas aquí no la toca.`;

  const diff = o.files.map((f) => `### ${f.path} (${f.status}, +${f.additions} −${f.deletions})\n${clip(f.patch ?? '(sin diff)', MAX_PATCH)}`).join('\n\n');

  return `${who}\n\nAntes de la primera pregunta, entiende el cambio: estos son sus archivos y su diff (puede venir recortado). Lee del clon lo que necesites.\n\n${clip(diff, MAX_DIFF)}`;
}

// One question, with what was selected and the file's diff.
export function questionText(q: StoredQuestion, file: PrFile | undefined, cloneAt: string | null): string {
  const lines = q.from && q.to ? (q.from === q.to ? `línea ${q.to}` : `líneas ${q.from}–${q.to}`) : 'el archivo';
  const stale =
    cloneAt && !cloneAt.startsWith(q.headSha) && !q.headSha.startsWith(cloneAt)
      ? `\n\nOjo: el clon está en ${cloneAt.slice(0, 7)}, no en ${q.headSha.slice(0, 7)}, el commit que la persona ve: lo que leas puede no coincidir.`
      : '';

  return [
    `Pregunta de ${q.askedBy} sobre \`${q.path}\`, ${lines} (commit ${q.headSha.slice(0, 7)}).`,
    `Lo seleccionado:\n\`\`\`\n${q.quote}\n\`\`\``,
    file?.patch ? `El diff de ese archivo:\n\`\`\`diff\n${clip(file.patch, MAX_PATCH)}\n\`\`\`` : '',
    `La pregunta: ${q.question}`,
    `Responde en español, en Markdown, corto y al punto: lo que la persona necesita para entender estas líneas. Lee el código del clon si hace falta. No cambies archivos.${stale}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}
