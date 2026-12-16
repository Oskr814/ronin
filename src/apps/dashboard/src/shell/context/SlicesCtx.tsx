import { ProjectIcon, shortKey } from '@apps/dashboard/src/lib/projects.js';
import { ProgressRing } from '@ui/components/progress-ring/ProgressRing.js';
import { useWords } from '../hooks.js';
import { isSlicePage, type Slice, SliceMark, workingSlice } from '../sidebar/SliceMark.js';
import { type Item, openSliceOf, S, select } from '../state.js';
import { CHECK_STATE, prUrl, sliceState } from './model.js';

// An issue's slices in the context column (#1002): how many are merged, at
// the top with the issue, like a tracker's project; then one row per slice
// with its icon, its issue in the tracker and how it stands, and its PR.
// On a slice's page (its issue's or its PR's) too, with that one marked.

export function SlicesCtx({ item }: { item: Item }) {
  const w = useWords()(item.repo);
  const slices = item.slices ?? [];
  const merged = slices.filter((s) => s.status === 'merged').length;
  const working = workingSlice(item);
  const state = (slice: Slice) => {
    if (slice.index === working && slice.status === 'pending') return 'ronin la implementa';
    if (slice.status === 'pending' && item.paused) return 'en pausa';
    // Planned with what it needs (#1002): what it waits for.
    const waits = (slice.dependsOn ?? []).filter((n) => slices.find((s) => s.index === n)?.status !== 'merged');
    if (slice.status === 'pending' && waits.length) return `espera la slice ${waits.map((n) => n + 1).join(' y ')}`;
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
      <h3>Slices</h3>
      <div className="sl-head">
        <ProjectIcon label="Issue con slices" />
        <button className="slt" title={item.title} onClick={() => void select(item.id)}>
          {item.number !== undefined ? `${w.issue.ref(item.number)} · ` : item.key ? `${shortKey(item.key)} · ` : ''}
          {item.title}
        </button>
        <span className="ring-c" title={`${merged} de ${slices.length} slices mergeadas`}>
          <ProgressRing done={merged} total={slices.length} />
          {merged} / {slices.length}
        </span>
      </div>
      <ol className="sl-list">
        {slices.map((slice) => {
          const link = slice.prNumber ? prUrl(item.repo, slice.prNumber) : null;
          return (
            <li key={slice.index} className={isSlicePage(item, slice, S.sel) ? 'here' : undefined}>
              <SliceMark slice={slice} repo={item.repo} working={slice.index === working} />
              <div className="b">
                {slice.issue || slice.prNumber !== null ? (
                  <button
                    className="slt"
                    title={slice.issue ? `Abrir la slice ${slice.index + 1}` : `Abrir ${w.change.the} ${w.change.ref(slice.prNumber!)}`}
                    onClick={() => void openSliceOf(item, slice)}
                  >
                    <span className="n">{slice.index + 1}</span>
                    {slice.title}
                  </button>
                ) : (
                  <span className="slt">
                    <span className="n">{slice.index + 1}</span>
                    {slice.title}
                  </span>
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
