import { useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { groupSlices, type Slice } from '@apps/dashboard/src/shell/sidebar/SliceMark.js';
import { type Item, openSliceOf } from '@apps/dashboard/src/shell/state.js';

// On a slice's page (#1002), its issue's or its PR's. Whose it is goes in
// the crumb (#1231): its spec, which opens it, «Parte 2 de 3» and, on its
// issue's page, the arrows to the one before and after. Nothing for an
// issue's only slice.
export function SliceCrumb({ issue, slice, own }: { issue: Item; slice: Slice; own: boolean }) {
  const shell = useShell();
  const w = useWords()(issue.repo);
  const slices = groupSlices(issue);
  if (!slices.length) return null;

  const ref = issue.number !== undefined ? w.issue.ref(issue.number) : issue.key ? shortKey(issue.key) : '';
  const at = slices.findIndex((s) => s.index === slice.index);
  const before = slices[at - 1];
  const after = slices[at + 1];

  return (
    <>
      <button className="crumb-l" title={ref ? `Abrir ${ref}` : undefined} onClick={() => shell.openItem(issue.id)}>
        {issue.title}
      </button>
      <span>
        › Parte {slice.index + 1} de {slices.length}
      </span>
      {own && slice.issue ? (
        <span className="slice-nav">
          <button
            className="btn-s"
            disabled={!before?.issue}
            aria-label="Parte anterior"
            title={before ? `${before.index + 1}. ${before.title}` : undefined}
            onClick={() => before && void openSliceOf(issue, before)}
          >
            ←
          </button>
          <button
            className="btn-s"
            disabled={!after?.issue}
            aria-label="Parte siguiente"
            title={after ? `${after.index + 1}. ${after.title}` : undefined}
            onClick={() => after && void openSliceOf(issue, after)}
          >
            →
          </button>
        </span>
      ) : null}
    </>
  );
}

// The slices it still waits for: one already merged no longer holds it.
export function SliceNeeds({ issue, slice }: { issue: Item; slice: Slice }) {
  const slices = groupSlices(issue);
  const needs = (slice.dependsOn ?? []).flatMap((n) => slices.find((s) => s.index === n && s.status !== 'merged') ?? []);

  return (
    <>
      {needs.map((n) => (
        <button key={n.index} className="chip plain goped" title={n.title} onClick={() => void openSliceOf(issue, n)}>
          depende de la parte {n.index + 1}
        </button>
      ))}
    </>
  );
}
