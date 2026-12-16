import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import type { StoredQuestion } from './store.js';
import type { StoredChange } from './changes-store.js';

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
  files: ChangedFile[];
}

// Before the first question of the process.
export function opening(o: Opening): string {
  const who = `Eres ronin, el compañero del pull request #${o.pr} (rama ${o.branch}) de ${o.repo}. Desde aquí, quienes revisan el pull request te preguntan sobre líneas que seleccionan en su diff, una pregunta por mensaje. Respondes sin cambiar archivos: solo lees el clon de la rama. Si alguien te pide abrir un issue, ábrelo con la skill ronin:open-issue y pásale el texto con \`--body\`.`;
  if (o.resumed) return `${who} Esta conversación sigue a la tuya sobre el cambio, en una copia: lo que respondas aquí no la toca.`;
  // The message after brings the diff itself (presentText).
  if (!o.files.length) return `${who}\n\nAntes de lo primero que te piden, entiende el cambio con el diff que viene abajo; lee del clon lo que necesites.`;

  const diff = o.files.map((f) => `### ${f.path} (${f.status}, +${f.additions} −${f.deletions})\n${clip(f.patch ?? '(sin diff)', MAX_PATCH)}`).join('\n\n');

  return `${who}\n\nAntes de la primera pregunta, entiende el cambio: estos son sus archivos y su diff (puede venir recortado). Lee del clon lo que necesites.\n\n${clip(diff, MAX_DIFF)}`;
}

// One question, with what was selected and the file's diff. One asked after
// an answer goes on in its thread: what was asked and answered before in it
// comes along, in case this process didn't hear it (the thread started on
// another one, or on another day).
const MAX_EARLIER = 4000;

export function questionText(q: StoredQuestion, file: ChangedFile | undefined, cloneAt: string | null, earlier: StoredQuestion[] = []): string {
  const lines = q.from && q.to ? (q.from === q.to ? `línea ${q.to}` : `líneas ${q.from}–${q.to}`) : 'el archivo';
  const stale =
    cloneAt && !cloneAt.startsWith(q.headSha) && !q.headSha.startsWith(cloneAt)
      ? `\n\nOjo: el clon está en ${cloneAt.slice(0, 7)}, no en ${q.headSha.slice(0, 7)}, el commit que la persona ve: lo que leas puede no coincidir.`
      : '';
  const thread = earlier
    .map(
      (e) =>
        `**${e.askedBy}:** ${e.question}\n\n**Tú:** ${e.status === 'answered' && e.answer ? e.answer : '(sin respuesta)'}${e.proposedChange ? `\n\nCAMBIO: ${e.proposedChange}` : ''}`,
    )
    .join('\n\n');

  return [
    earlier.length
      ? `${q.askedBy} sigue la conversación sobre \`${q.path}\`, ${lines} (commit ${q.headSha.slice(0, 7)}).`
      : `Pregunta de ${q.askedBy} sobre \`${q.path}\`, ${lines} (commit ${q.headSha.slice(0, 7)}).`,
    `Lo seleccionado:\n\`\`\`\n${q.quote}\n\`\`\``,
    file?.patch ? `El diff de ese archivo:\n\`\`\`diff\n${clip(file.patch, MAX_PATCH)}\n\`\`\`` : '',
    thread ? `Lo que ya se habló en esta conversación:\n\n${clip(thread, MAX_EARLIER)}` : '',
    earlier.length ? `Lo que pregunta ahora: ${q.question}` : `La pregunta: ${q.question}`,
    // A thread deleted to ask again from scratch (after a fix, say): its answers still in the session.
    earlier.length
      ? ''
      : 'Es una conversación nueva: si en esta sesión ya te preguntaron algo parecido, respóndelo de cero, leyendo el código como está ahora, sin apoyarte en lo que respondiste antes.',
    `Responde en español, en Markdown, corto y al punto: lo que la persona necesita para entender estas líneas. Lee el código del clon si hace falta. No cambies archivos.${stale}`,
    CHANGE_ASKED,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// What's written in a thread may ask for a change instead of a question:
// ronin doesn't make it at once, it says what it would change and marks it
// (CAMBIO), and goes on refining it as the thread goes. Once the person
// agrees, it marks it to be made (APLICAR) and ronin makes it then; the
// person can also make the last one offered with a click (readProposed).
const CHANGE_ASKED = [
  `Si lo que escribe pide cambiar el código (hazlo, cámbialo, agrega…) y no es una pregunta, todavía no lo cambies: di en una o dos líneas qué cambiarías y en qué archivos, y termina con una línea aparte que empiece con \`CAMBIO:\` y diga el cambio completo, como se lo pedirías a quien lo hace sin haber leído esta conversación.`,
  `Mientras la conversación siga afinando ese cambio, cada respuesta termina otra vez con su línea \`CAMBIO:\`, con el cambio como quedó con todo lo que se dijo.`,
  `Cuando la persona da el visto bueno (sí, hazlo, aplícalo, adelante, o una última precisión junto con el visto bueno), responde en una línea qué se va a hacer y termina con una línea aparte que empiece con \`APLICAR:\` y el cambio completo, como quedó: ronin lo hace en ese momento. Si no queda claro que lo aprueba, pregúntalo y vuelve a terminar con \`CAMBIO:\`.`,
  `No anuncies que es un pedido de cambio ni le digas a la persona con qué palabras aprobarlo: la caja ya le ofrece hacerlo.`,
  `Si es una pregunta, no pongas ninguna de las dos líneas.`,
].join(' ');

// The answer without its change line, the change it offers, and whether
// the person already agreed to it (APLICAR): then ronin makes it.
export function readProposed(reply: string): { answer: string; proposed: string | null; apply: boolean } {
  const lines = reply.trimEnd().split('\n');
  const mark = /^\s*\**(CAMBIO|APLICAR):\**\s*/;
  const at = lines.length - 1 - [...lines].reverse().findIndex((l) => mark.test(l));
  if (!lines.some((l) => mark.test(l))) return { answer: reply, proposed: null, apply: false };

  const apply = lines[at]!.match(mark)![1] === 'APLICAR';
  const proposed = lines[at]!.replace(mark, '')
    .replace(/^`([^`]*)`$/, '$1')
    .trim();
  const answer = [...lines.slice(0, at), ...lines.slice(at + 1)].join('\n').trim();

  return proposed ? { answer: answer || proposed, proposed, apply } : { answer: reply, proposed: null, apply: false };
}

// Asked to present the PR (#898, part 3): the light presentation, as the
// skill says, in a JSON reply. Every file, even when the diff comes clipped,
// and the diff numbered, for the lines of its findings and questions.
const MAX_FILES = 20_000;

export function presentText(o: { headSha: string; cloneAt: string | null; files: ChangedFile[]; diff: string; resumed: boolean }): string {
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
    `Responde solo con el objeto JSON de la skill, sin nada antes ni después. No cambies archivos.${stale}`,
  ].join('\n\n');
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
