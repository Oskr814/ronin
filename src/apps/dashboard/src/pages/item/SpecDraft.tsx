import type { ReactNode } from 'react';
import { type SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { useSpec, useSpecFiles, type SpecMessage } from '@apps/dashboard/src/lib/spec.js';
import { changedSections, draftOf, sectionAnchor, sectionKey, SLICES_SECTION, SPEC_FILE, UNDEFINED_YET } from '@apps/dashboard/src/lib/spec-draft.js';
import { Skeleton } from '@apps/dashboard/src/lib/runs.js';
import { addedText } from './files/SpecFiles.js';
import { Slices } from './components/Doc/Slices.js';

// The Spec tab (#1086): the draft ronin writes as the conversation goes,
// never empty. Its sections in order, the ones the last answer changed
// marked; once approved, its slices under it. One talks it over in the
// column, and Archivos keeps its diff.

// What a section still without text says.
const EMPTY: Record<string, string> = { 'preguntas-abiertas': 'Ninguna por ahora.' };

// The last answer of ronin's that changed the draft.
const lastChange = (messages: SpecMessage[]) => messages.findLast((m) => m.author === 'ronin' && m.status === 'done' && m.changed.length > 0);

// `parts`: its parts' list (#1231), under the draft's line: a spec with parts is the page that lists them.
export function SpecDraft({ item, parts }: { item: SnapshotItem; parts?: ReactNode }) {
  const conversation = useSpec(item.id).data;
  const session = conversation?.session ?? null;
  const files = useSpecFiles(session?.id);
  if (!conversation || (session && files.isLoading))
    return (
      <div className="doc" id="doc">
        <Skeleton kind="ficha" label="Cargando el spec…" />
      </div>
    );

  const file = files.data?.files.find((f) => f.path === `${files.data.specDir}/${SPEC_FILE}`);
  const text = file?.content ?? (file?.status === 'added' && file.patch ? addedText(file.patch) : null);
  const last = lastChange(conversation.messages);
  const sections = draftOf(text, changedSections(last?.changed ?? []));
  const updated = last ? (last.endedAt ?? last.createdAt) : null;

  return (
    <div className="doc" id="doc">
      <div className="page spec-doc">
        {session?.approvedAt ? (
          // Approved in ronin (#1141): fixed, the plan its parts were made with.
          <p className="m">
            Aprobado por {session.approvedBy} {when(session.approvedAt)} · ya no cambia
          </p>
        ) : (
          <p className="m">Borrador de ronin · se completa con la conversación{updated ? ` · actualizado ${when(updated)}` : ''}</p>
        )}
        {parts}
        {sections.map((s) => (
          <section key={s.key} id={sectionAnchor(s.title)} className={s.changed ? 'chg' : undefined}>
            <h2>
              {s.title}
              {s.changed && <span className="tag">cambió</span>}
            </h2>
            {s.body ? <Md text={s.body} repo={item.repo} /> : <p className="tbd">{EMPTY[s.key] ?? UNDEFINED_YET}</p>}
          </section>
        ))}
        {/* Where «Cambió en el spec: Partes» takes one (#959), unless spec.md has its own. */}
        <div id={sections.some((s) => s.key === sectionKey(SLICES_SECTION)) ? undefined : sectionAnchor(SLICES_SECTION)}>
          <Slices item={item} />
        </div>
      </div>
    </div>
  );
}
