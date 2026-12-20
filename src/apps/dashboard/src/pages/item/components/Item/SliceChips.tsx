import { useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { groupSlices, type Slice } from '@apps/dashboard/src/shell/sidebar/SliceMark.js';
import { type Item, openSliceOf } from '@apps/dashboard/src/shell/state.js';

// On a slice's page (#1002), its issue's or its PR's: which one of whose,
// back to its issue; the slices it needs; and, on its issue's page, the
// arrows to the one before and after. Nothing for an issue's only slice.
export function SliceChips({ issue, slice, own }: { issue: Item; slice: Slice; own: boolean }) {
  const shell = useShell();
  const w = useWords()(issue.repo);
  const slices = groupSlices(issue);
  if (!slices.length) return null;

  const ref = issue.number !== undefined ? w.issue.ref(issue.number) : issue.key ? shortKey(issue.key) : issue.title;
  const at = slices.findIndex((s) => s.index === slice.index);
  const before = slices[at - 1];
  const after = slices[at + 1];
  const needs = (slice.dependsOn ?? []).flatMap((n) => slices.find((s) => s.index === n) ?? []);

  return (
    <>
      <button className="chip plain goped" title={issue.title} onClick={() => shell.openItem(issue.id)}>
        parte {slice.index + 1} de {slices.length} de {ref}
      </button>
      {needs.map((n) => (
        <button key={n.index} className="chip plain goped" title={n.title} onClick={() => void openSliceOf(issue, n)}>
          depende de la parte {n.index + 1}
        </button>
      ))}
      {own && slice.issue ? (
        <span className="slice-nav">
          <button
            className="gh"
            disabled={!before?.issue}
            aria-label="Parte anterior"
            title={before ? `${before.index + 1}. ${before.title}` : undefined}
            onClick={() => before && void openSliceOf(issue, before)}
          >
            ←
          </button>
          <button
            className="gh"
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
