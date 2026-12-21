import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import type { StoredChange } from './changes-store.js';

// What the companion is told (#898, part 2): who it is, on its first
// message, then the presentation or each change asked of it.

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
  files: ChangedFile[];
}

// Before the first task of the process.
export function opening(o: Opening): string {
  const who = `Eres ronin, el compañero del pull request #${o.pr} (rama ${o.branch}) de ${o.repo}. Desde aquí, quienes revisan el pull request te piden presentarlo o hacer cambios, uno por mensaje. Cambias archivos solo cuando el mensaje lo dice; si no, solo lees el clon de la rama. Si alguien te pide abrir un issue, ábrelo con la skill ronin:open-issue y pásale el texto con \`--body\`.`;
  if (o.resumed) return `${who} Esta conversación sigue a la tuya sobre el cambio, en una copia: lo que respondas aquí no la toca.`;
  // The message after brings the diff itself (presentText).
  if (!o.files.length) return `${who}\n\nAntes de lo primero que te piden, entiende el cambio con el diff que viene abajo; lee del clon lo que necesites.`;

  const diff = o.files.map((f) => `### ${f.path} (${f.status}, +${f.additions} −${f.deletions})\n${clip(f.patch ?? '(sin diff)', MAX_PATCH)}`).join('\n\n');

  return `${who}\n\nAntes de lo primero que te piden, entiende el cambio: estos son sus archivos y su diff (puede venir recortado). Lee del clon lo que necesites.\n\n${clip(diff, MAX_DIFF)}`;
}

// Asked to present the PR (#898, part 3): the light presentation, as the
// skill says, in a JSON reply. Every file, even when the diff comes clipped,
// and the diff numbered, for the lines of its findings and questions.
const MAX_FILES = 20_000;

// `focus`: what the person asked to look at above all, in the chat (#1149, part 3).
// `findings: false`: ronin's own PR, whose findings its internal review leaves (#1244).
export function presentText(o: {
  headSha: string;
  cloneAt: string | null;
  files: ChangedFile[];
  diff: string;
  resumed: boolean;
  focus?: string | null;
  findings?: boolean;
}): string {
  const stale =
    o.cloneAt && !o.cloneAt.startsWith(o.headSha) && !o.headSha.startsWith(o.cloneAt)
      ? `\n\nOjo: el clon está en ${o.cloneAt.slice(0, 7)}, no en ${o.headSha.slice(0, 7)}: el diff de abajo es el que cuenta.`
      : '';

  return [
    `Usa la skill ronin:present-pr: presenta este pull request, en el commit ${o.headSha.slice(0, 7)}.`,
    o.resumed
      ? 'Lo escribiste tú, en la conversación que esta sigue: las decisiones, lo que descartaste y lo que quedó sin probar salen de ahí.'
      : 'Lo escribió otra persona: es tu lectura del cambio, sin atribuirle intenciones al autor que el código o la descripción no digan.',
    `Sus ${o.files.length} archivos, todos:\n\`\`\`\n${clip(o.files.map((f) => `${f.path} (${f.status}, +${f.additions} −${f.deletions})`).join('\n'), MAX_FILES)}\n\`\`\``,
    `El diff, con el número de cada línea antes y después (puede venir recortado: lee del clon lo que falte):\n\`\`\`\n${clip(o.diff, MAX_DIFF)}\n\`\`\``,
    o.findings === false
      ? 'Esta vez sin hallazgos: los deja la review interna de ronin. `findings` va vacío.'
      : 'Hasta 8 hallazgos, de lo más grave a lo más leve (`bug`, `risk`, `behavior`, `decision`, `assumption`, `shortcut`), cada uno sobre sus líneas del diff, con el trozo exacto de la primera en `snippet` y una frase corta.',
    o.focus && o.findings !== false
      ? `La persona pidió fijarse sobre todo en: ${o.focus.replace(/\s+/g, ' ').trim()}. Busca primero ahí, sin dejar fuera algo grave de otra parte, y marca con \`"focus": true\` los hallazgos que tienen que ver con eso. Si nada de eso merece un hallazgo, no lo inventes.`
      : '',
    `Responde solo con el objeto JSON de la skill, sin nada antes ni después. No cambies archivos.${stale}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// The findings already on the PR, for an analysis of the new commits: each
// with its id, where it is at the head and what it says.
export interface KnownFinding {
  id: string;
  kind: string;
  status: string;
  path: string;
  lineFrom: number;
  lineText: string;
  title: string;
  text: string;
}

const STATUS: Record<string, string> = {
  open: 'abierto',
  stale: 'desactualizado: su línea cambió',
  resolved: 'resuelto por una persona',
  fixed: 'resuelto por un commit',
};

// Asked to analyze only what came after the last analysis (#1149, part 4):
// the diff of those commits, numbered, and the findings already there.
export function followUpText(o: {
  headSha: string;
  since: string;
  commits: number;
  cloneAt: string | null;
  diff: string;
  known: KnownFinding[];
  resumed: boolean;
  focus?: string | null;
}): string {
  const stale =
    o.cloneAt && !o.cloneAt.startsWith(o.headSha) && !o.headSha.startsWith(o.cloneAt)
      ? `\n\nOjo: el clon está en ${o.cloneAt.slice(0, 7)}, no en ${o.headSha.slice(0, 7)}: el diff de abajo es el que cuenta.`
      : '';
  const known = o.known.length
    ? o.known
        .map(
          (f) => `- id \`${f.id}\` · ${f.kind} · ${STATUS[f.status] ?? f.status} · ${f.path}:${f.lineFrom} \`${f.lineText.trim()}\`\n  ${f.title}: ${f.text}`,
        )
        .join('\n')
    : '(ninguno)';

  return [
    `Usa la skill ronin:present-pr, en «Analizar lo nuevo»: desde el último análisis (${o.since.slice(0, 7)}) llegaron ${o.commits === 1 ? '1 commit' : `${o.commits} commits`}, hasta ${o.headSha.slice(0, 7)}. Analiza solo lo que cambiaron.`,
    o.resumed
      ? 'Lo escribiste tú, en la conversación que esta sigue.'
      : 'Lo escribió otra persona: es tu lectura del cambio, sin atribuirle intenciones al autor que el código o la descripción no digan.',
    `Los hallazgos que ya hay, con su línea en ${o.headSha.slice(0, 7)}:\n${known}`,
    `El diff de esos commits, con el número de cada línea antes y después (puede venir recortado: lee del clon lo que falte):\n\`\`\`\n${clip(o.diff, MAX_DIFF)}\n\`\`\``,
    o.focus
      ? `La persona pidió fijarse sobre todo en: ${o.focus.replace(/\s+/g, ' ').trim()}. Marca con \`"focus": true\` los hallazgos nuevos que tienen que ver con eso.`
      : '',
    `Responde solo con el objeto JSON de «Analizar lo nuevo», sin nada antes ni después. No cambies archivos.${stale}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// A change asked of the companion (#898, part 6): this time it edits the
// clone, and ronin commits what it wrote. Its reply ends with the commit's
// subject (changeReply reads it).
export function changeText(c: StoredChange, file: ChangedFile | undefined, undone: string[]): string {
  const where = c.path ? ` sobre \`${c.path}\`${c.from && c.to ? (c.from === c.to ? `, línea ${c.to}` : `, líneas ${c.from}–${c.to}`) : ''}` : '';

  return [
    undone.length
      ? `Antes: la persona deshizo lo que hiciste para estos pedidos, y sus archivos volvieron a como estaban. No lo rehagas si no te lo piden.\n${undone.map((t) => `- ${t.split('\n')[0]}`).join('\n')}`
      : '',
    `Usa la skill ronin:live-edit. Cambio que pide ${c.askedBy}${where}.`,
    c.quote ? `Lo seleccionado:\n\`\`\`\n${c.quote}\n\`\`\`` : '',
    c.page ? `Lo pide desde la preview, en la página ${c.page}.` : '',
    c.pick
      ? [
          'El elemento que señaló en la página:',
          `- ${c.pick.label}`,
          c.pick.selector ? `- selector: ${c.pick.selector}` : '',
          c.pick.component ? `- componente: ${c.pick.component}` : '',
          c.pick.file ? `- archivo: ${c.pick.file}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '',
    file?.patch ? `El diff de ese archivo en el pull request:\n\`\`\`diff\n${clip(file.patch, MAX_PATCH)}\n\`\`\`` : '',
    `El pedido: ${c.request}`,
    [
      'Esta vez sí cambias archivos: haz el cambio en el clon, con Edit y Write, lo justo para lo que se pide y siguiendo cómo está escrito el resto del código.',
      'Si el cambio toca comportamiento, agrega o actualiza sus pruebas donde el repositorio ya prueba eso, y córrelas antes de terminar: solo las que tocan lo que cambiaste, una corrida, con el comando de pruebas del repositorio (`pnpm test <archivo>` o el que diga su `package.json`). Si fallan por tu cambio, corrígelo.',
      'Para borrar un archivo, corre `git rm <ruta>`. Corre cada comando solo, sin encadenarle otros: se permiten `git rm` y los de construcción y pruebas del repositorio, y los demás (`sed`, `cat`) se rechazan. Que se rechace uno no quiere decir que los demás no estén permitidos.',
      'No haces commits: ronin hace un commit con los archivos que escribas, sin subirlo, y la preview de la rama, si está arriba, lo muestra al recargarse.',
      'Si lo que se pide es un dato de la preview (un registro, un estado, un flag en la base), ajústalo en su base con `ronin-act app.exec`, como dice la skill.',
      'Si es una pregunta, contéstala sin cambiar nada, directo: no digas que no cambiaste nada ni que es una pregunta.',
      'Si el pedido no se entiende, no conviene o ya está hecho, no cambies nada y explica por qué.',
      'Responde en español, corto: si cambiaste algo, qué y dónde, qué pruebas corriste y si pasan, y termina con una línea `Commit: <asunto del commit>`, en el estilo de los commits de la rama.',
    ].join(' '),
  ]
    .filter(Boolean)
    .join('\n\n');
}

// The commit of the change, refused by the repository's hooks: what they
// printed goes back to the agent, which fixes it as a person would (the
// skill's «Cuando el commit se rechaza»). ronin tries the commit again.
export function hookText(output: string): string {
  return [
    'Usa la skill ronin:live-edit. ronin intentó hacer el commit de tu cambio y los hooks del repositorio lo rechazaron. Esto es lo que imprimieron:',
    `\`\`\`\n${output}\n\`\`\``,
    [
      'Lee el error como lo leería quien escribió el cambio y corrígelo, como dice la skill en «Cuando el commit se rechaza»: si es del código, arréglalo con Edit y Write;',
      'si falta algo del entorno (un paquete del monorepo sin construir, dependencias sin instalar), córrelo con los comandos de la skill.',
      'No hagas el commit: ronin lo vuelve a intentar cuando respondas.',
      'Responde en una frase qué corregiste. Si no tiene arreglo dentro del pedido, no cambies nada y explica por qué.',
    ].join(' '),
  ].join('\n\n');
}

// The reply, without its last «Commit:» line, and that subject: the reply's
// first line if it gave none.
export function changeReply(reply: string): { text: string; subject: string } {
  const lines = reply.trim().split('\n');
  let at = lines.length - 1;
  while (at >= 0 && !/^\s*`?Commit:\s*/i.test(lines[at]!)) at--;
  const given =
    at >= 0
      ? lines[at]!.replace(/^\s*`?Commit:\s*/i, '')
          .replace(/`\s*$/, '')
          .trim()
      : '';
  const text = (at >= 0 ? lines.filter((_, i) => i !== at) : lines).join('\n').trim();
  const whole = (given || text.split('\n')[0] || 'Cambio pedido desde el tablero').replace(/^[#*\s-]+/, '');
  // A long one, cut at the last word that fits.
  const subject = whole.length <= 72 ? whole : `${whole.slice(0, 71).replace(/\s+\S*$/, '')}…`;

  return { text, subject };
}
