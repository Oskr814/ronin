import { type SnapshotItem, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { groupSlices, type Slice, SliceMark, workingSlice } from '@apps/dashboard/src/shell/sidebar/SliceMark.js';
import { openSliceOf } from '@apps/dashboard/src/shell/state.js';
import { CHECK_STATE, prUrl, sliceState } from '@apps/dashboard/src/pages/item/components/Item/model.js';
import { ProgressRing } from '@ui/components/progress-ring/ProgressRing.js';
import { beforePublishing } from '@apps/dashboard/src/lib/runs.js';

// An issue's slices, under its body (#1002): how many are merged, then one
// row per slice with its icon, its issue in the tracker, how it stands and
// its PR. Nothing for an issue without slices, or with
// a single one: it's the issue itself.
export function Slices({ item }: { item: SnapshotItem }) {
  const w = useWords()(item.repo);
  const slices = groupSlices(item);
  if (!slices.length) return null;
  const merged = slices.filter((s) => s.status === 'merged').length;
  const working = workingSlice(item);

  const state = (slice: Slice) => {
    // Done, ronin reviews it before publishing it (#1220).
    if (slice.index === working && slice.status === 'pending')
      return item.lastRun && beforePublishing(item.lastRun) ? 'ronin la revisa antes de publicarla' : 'ronin la implementa';
    if (slice.staged === 'review') return 'hecha, espera su review antes de publicarse';
    if (slice.staged === 'publish') return 'revisada, ronin la publica';
    if (slice.status === 'pending' && item.paused) return 'en pausa';

    // Planned with what it needs (#1002): what it waits for.
    const waits = (slice.dependsOn ?? []).filter((n) => slices.find((s) => s.index === n)?.status !== 'merged');
    if (slice.status === 'pending' && waits.length) return `espera la parte ${waits.map((n) => n + 1).join(' y ')}`;

    const detail =
      slice.status === 'open'
        ? [
            slice.checks && slice.checks !== 'none' ? `checks: ${CHECK_STATE[slice.checks][1]}` : null,
            slice.reviewDecision === 'APPROVED' ? 'aprobada' : slice.reviewDecision === 'CHANGES_REQUESTED' ? 'cambios pedidos' : null,
          ]
            .filter(Boolean)
            .join(', ')
        : '';

    return `${sliceState(w)[slice.status][1]}${detail ? `, ${detail}` : ''}`;
  };

  return (
    <section className="orch">
      <h3>
        Partes
        <span className="ring-c" title={`${merged} de ${slices.length} partes mergeadas`}>
          <ProgressRing done={merged} total={slices.length} />
          {merged} / {slices.length}
        </span>
      </h3>
      <ol className="sl-list">
        {slices.map((slice) => {
          const link = slice.prNumber ? prUrl(item.repo, slice.prNumber) : null;
          const name = (
            <>
              <span className="n">{slice.index + 1}</span>
              {slice.title}
            </>
          );

          return (
            <li key={slice.index}>
              {/* The head's chip is the one that spins (#519). */}
              <SliceMark slice={slice} repo={item.repo} working={slice.index === working} still />
              <div className="b">
                {slice.issue || slice.prNumber !== null ? (
                  <button
                    className="slt"
                    title={slice.issue ? `Abrir la parte ${slice.index + 1}` : `Abrir ${w.change.the} ${w.change.ref(slice.prNumber!)}`}
                    onClick={() => void openSliceOf(item, slice)}
                  >
                    {name}
                  </button>
                ) : (
                  <span className="slt">{name}</span>
                )}
                <small>
                  {slice.issue ? `${shortKey(slice.issue.key)} · ` : ''}
                  {state(slice)}
                </small>
              </div>
              {link ? (
                <a href={link} target="_blank" rel="noopener">
                  {w.change.ref(slice.prNumber!)} ↗
                </a>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
