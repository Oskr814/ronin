import { useWords, type SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { lastAnswerN, useSpec, useSpecFiles } from '@apps/dashboard/src/lib/spec.js';
import { DraftFiles } from './LiveFiles.js';

// Archivos of an issue whose spec is being talked over (#772), before its
// pull request: the draft ronin writes in its own checkout, read only,
// with what the last answer changed marked. One talks to ronin in the
// column's chat (#1086), not here.
export function SpecFiles({ item }: { item: SnapshotItem }) {
  const w = useWords()(item.repo);
  const conversation = useSpec(item.id).data;
  const session = conversation?.session ?? null;
  const q = useSpecFiles(session?.id);
  const last = conversation ? lastAnswerN(conversation.messages) : null;
  const files = (q.data?.files ?? []).map((f) => ({
    ...f,
    // Saved before Archivos rendered Markdown: a new file is its patch's lines.
    ...(f.content === undefined && f.status === 'added' && f.patch ? { content: addedText(f.patch) } : {}),
    recent: last !== null && f.changedIn === last,
    ...(last !== null && f.changedIn === last ? { tag: 'última respuesta', tagTitle: 'Lo cambió la última respuesta de ronin' } : {}),
  }));

  return (
    <DraftFiles
      item={item}
      anchor="files-spec"
      base={q.data?.base ?? ''}
      loading={q.isLoading || !session}
      empty="ronin todavía no escribió el spec."
      files={files}
      {...(session && session.status !== 'closed' ? { annotate: { session: session.id } } : {})}
      band={
        session && (
          <div className="lv-band">
            <Dot cls="warn" />
            <span>
              <b>Borrador:</b> lo que ronin escribió en su copia de trabajo, en la rama <span className="mono">{session.branch}</span>, todavía sin{' '}
              {w.change.one}. Se actualiza con cada respuesta. Comenta una parte (selecciona el texto, o un número de línea en Código) y envía los comentarios
              juntos: ronin los responde en el chat.
            </span>
          </div>
        )
      }
    />
  );
}

// A new file's text, from its patch: every line it adds.
export function addedText(patch: string): string {
  return patch
    .split('\n')
    .filter((l) => l.startsWith('+'))
    .map((l) => l.slice(1))
    .join('\n');
}
