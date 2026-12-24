import { useState } from 'react';
import { useWords, type SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { lastAnswerN, useSpec, useSpecFiles, useSpecVersionFiles, useSpecVersions, type SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { DraftFiles, type DraftFile } from './LiveFiles.js';
import { SourceSwitch, type RunOption } from './SourceSwitch.js';
import { SpecVersionPicker } from './components/SpecVersionPicker.js';

// Archivos of an issue whose spec is being talked over (#772), before its
// pull request: the draft ronin writes in its own checkout, read only,
// with what the last answer changed marked. One talks to ronin in the
// column's chat (#1086), not here.
// A spec in ronin (#1141) has no pull request: Archivos is always its
// files, by their path in its folder, approved or not, with its versions
// above them (SpecVersionPicker).
export function SpecFiles({ item, run }: { item: SnapshotItem; run?: RunOption | null }) {
  const conversation = useSpec(item.id).data;
  const session = conversation?.session ?? null;
  const local = Boolean(session?.specRepo);
  const q = useSpecFiles(session?.id);
  const versions = useSpecVersions(session?.id, local).data ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const version = useSpecVersionFiles(session?.id ?? '', versions.some((v) => v.sha === chosen) ? chosen : null);
  const last = conversation ? lastAnswerN(conversation.messages) : null;
  // In ronin, a file's path in the spec's folder: the checkout's is ronin's own.
  const shown = (path: string) => (local && q.data?.specDir && path.startsWith(`${q.data.specDir}/`) ? path.slice(q.data.specDir.length + 1) : path);
  const files = (q.data?.files ?? []).map((f) => ({
    ...f,
    path: shown(f.path),
    // Saved before Archivos rendered Markdown: a new file is its patch's lines.
    ...(f.content === undefined && f.status === 'added' && f.patch ? { content: addedText(f.patch) } : {}),
    recent: last !== null && f.changedIn === last,
    ...(last !== null && f.changedIn === last ? { tag: 'última respuesta', tagTitle: 'Lo cambió la última respuesta de ronin' } : {}),
  }));
  const versionPicker = local && <SpecVersionPicker versions={versions} chosen={chosen} now={files.length} choose={setChosen} />;
  const picker = (versionPicker || run) && (
    <>
      {run && <SourceSwitch item={item} prCount={files.length} run={run} spec />}
      {versionPicker}
    </>
  );

  if (chosen && session)
    return (
      <DraftFiles
        item={item}
        anchor={`files-spec-${chosen}`}
        base={chosen}
        loading={version.isLoading}
        empty={version.error ? `No se pudo leer esa versión: ${version.error.message}` : 'Esa versión no cambia ningún archivo.'}
        files={(version.data ?? []).map(asDraft)}
        tool={picker}
      />
    );

  return (
    <DraftFiles
      item={item}
      anchor="files-spec"
      base={q.data?.base ?? ''}
      loading={q.isLoading || !session}
      empty="ronin todavía no escribió el spec."
      files={files}
      {...(picker ? { tool: picker } : {})}
      {...(session && session.status !== 'closed' ? { annotate: { session: session.id } } : {})}
      band={session && <Band item={item} session={session} />}
    />
  );
}

function Band({ item, session }: { item: SnapshotItem; session: SpecSession }) {
  const w = useWords()(item.repo);
  const comment = 'Comenta una parte (selecciona el texto, o un número de línea en Código) y envía los comentarios juntos: ronin los responde en el chat.';
  if (!session.specRepo)
    return (
      <div className="lv-band">
        <Dot cls="warn" />
        <span>
          <b>Borrador:</b> lo que ronin escribió en su copia de trabajo, en la rama <span className="mono">{session.branch}</span>, todavía sin {w.change.one}.
          Se actualiza con cada respuesta. {comment}
        </span>
      </div>
    );
  if (session.approvedAt)
    return (
      <div className="lv-band">
        <Dot cls="ok" />
        <span>
          <b>Aprobado</b> por {session.approvedBy} {when(session.approvedAt)}: el spec ya no cambia. Un ajuste se hace sobre las partes.
        </span>
      </div>
    );

  return (
    <div className="lv-band">
      <Dot cls="warn" />
      <span>
        <b>Borrador:</b> los archivos del spec, guardados en ronin. Cada respuesta que los cambia queda como una versión. {comment}
      </span>
    </div>
  );
}

const asDraft = (f: { path: string; status: string; additions: number; deletions: number; patch: string }): DraftFile => ({
  path: f.path,
  status: f.status === 'added' || f.status === 'removed' ? f.status : 'modified',
  additions: f.additions,
  deletions: f.deletions,
  patch: f.patch,
});

// A new file's text, from its patch: every line it adds.
export function addedText(patch: string): string {
  return patch
    .split('\n')
    .filter((l) => l.startsWith('+'))
    .map((l) => l.slice(1))
    .join('\n');
}
