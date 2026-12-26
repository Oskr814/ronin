import { fence, THREAD_REPLY_MAX } from '@platform/agents/prompts.js';
import type { BotThread, KnownFinding } from './types.js';

// What the external review needs from one of its own past threads: where it
// sits now, its title and visible part (not the collapsed detail and agent
// prompt), and what people answered. All of it fenced as untrusted.

export function describeThread(t: BotThread): string {
  const where = t.path == null ? '' : t.line != null ? ` en ${t.path}:${t.line}` : ` (desactualizado, estaba en ${t.path}:${t.originalLine ?? '?'})`;
  const visible = t.body.split('<details>')[0].trim();
  const reactions = t.thumbsUp + t.thumbsDown > 0 ? ` — reacciones: 👍 ${t.thumbsUp}, 👎 ${t.thumbsDown}` : '';
  const replies = t.replies.map((r) => `\n  - Respuesta ${r.byRonin ? 'tuya' : 'de una persona'}: ${fence('REPLY', r.body.slice(0, THREAD_REPLY_MAX))}`);
  return `- Hilo ${t.id}${where}${reactions}: ${fence('THREAD', visible)}${replies.join('')}`;
}

// One finding ronin already shows, for the incremental review to say whether a commit fixed it.
export const knownLine = (f: KnownFinding) => `- id ${f.id} · ${f.kind} · ${f.path}:${f.line} \`${f.lineText.trim().slice(0, 200)}\` · ${f.title}`;

// How a review shows a finding before it ends (#1470): only where it has ronin's actions.
export const confirmLine = (outputDir: string) =>
  `Muestra cada hallazgo en cuanto lo confirmes, sin esperar al final: escríbelo en un archivo de ${outputDir}, como {"finding": {…}} con la forma de uno de "findings", y corre "ronin-act finding.confirm --json-file <ruta>".`;
