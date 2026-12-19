import { useEffect } from 'react';
import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { announce, useFlash } from '@apps/dashboard/src/lib/motion.js';
import { RunDot } from '@apps/dashboard/src/lib/runs.js';
import { capital, type Words } from '@apps/dashboard/src/lib/words.js';
import { useWords } from '../hooks.js';
import { Live } from '../Live.js';
import { ProjectIcon } from '@apps/dashboard/src/lib/projects.js';
import { ProgressRing } from '@ui/components/progress-ring/ProgressRing.js';
import { type Item, openSliceOf, projectColor, S, select } from '../state.js';
import { itemAge, itemLast, itemSub } from './itemText.js';
import { groupSlices, isSlicePage, SliceMark, workingSlice } from './SliceMark.js';

const EXPLORE_ICON = (
  <svg className="pin-ico" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="8" />
    <path d="m15 9-2 4-4 2 2-4z" />
  </svg>
);

// What an item is or how it stands, on its row and in the rail. The open
// one's page says it's going on: it doesn't spin here too (#519). A blocked
// group says so.
export function ItemMark({ item }: { item: Item }) {
  if (item.pinned) return EXPLORE_ICON;
  if (groupSlices(item).length && item.status !== 'blocked') return <ProjectIcon label="Issue con slices" />;

  return <RunDot state={item.status} still={S.sel === item.id} />;
}

// An item's preview, on its sidebar row: ready to open, or still on its way
// (its data being prepared).
function PreviewTag({ preview, w }: { preview: Item['preview']; w: Words }) {
  // A paused one (#898) has nothing to open: its tab says so.
  if (!preview || preview.paused) return null;
  const ready = !preview.preparing;
  const of = w.change.ref(preview.prNumber);
  const title = ready ? `Preview de ${of} lista` : `Preview de ${of}: preparando los datos`;
  return (
    <span className={`pvtag ${ready ? 'ok' : 'prep'}`} title={title}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="4" width="18" height="13" rx="2" />
        <path d="M8 21h8M12 17v4" />
      </svg>
      {ready ? 'preview' : 'preview…'}
    </span>
  );
}

// The portal request an issue came from (#132), while it's still going:
// the request itself is on Pedidos del portal.
const pedidoOf = (item: Item) => (item.kind === 'issue' ? (S.snap?.pedidos ?? []).find((p) => p.repo === item.repo && p.issue === item.number) : undefined);

// The statuses a row is highlighted for when it moves into one (#372), and
// the last one each item was seen in.
const NOTICED = ['running', 'blocked', 'waiting'];
const seenStatus = new Map<string, string>();

// `hit`: the PR number the search found the issue by, whose slice shows highlighted.
export function ItemRow({ item, hit }: { item: Item; hit: number | null }) {
  const w = useWords()(item.repo);
  const flash = useFlash(item.id, item.status, seenStatus, (status) => NOTICED.includes(status));
  useEffect(() => {
    if (flash && item.status === 'blocked') announce(`${item.title}: quedó bloqueado.`);
  }, [flash, item.status, item.title]);
  const pedido = pedidoOf(item);
  const last = itemLast(item);
  // A slice's page (its issue's, its PR's) keeps its issue's slices in sight.
  const slices = groupSlices(item);
  const showSlices =
    slices.length > 0 &&
    (S.sel === item.id || slices.some((slice) => isSlicePage(item, slice, S.sel)) || item.status === 'running' || item.status === 'blocked' || hit);
  const working = workingSlice(item);
  const merged = slices.filter((s) => s.status === 'merged').length;
  // Its only slice has no row of its own: its PR's page marks the issue's.
  const current = S.sel === item.id || (!slices.length && (item.slices ?? []).some((slice) => isSlicePage(item, slice, S.sel)));
  // An issue with several slices is a group, like a tracker's project (#954): its
  // icon, how many are merged, and its slices in its box.
  const row = (
    <button
      className={`item ${item.pinned ? 'pinned' : ''}${flash ? ' flash' : ''}`}
      data-id={item.id}
      aria-current={current}
      title={item.pinned ? `${capital(w.change.one)} de exploración: sus fichas se revisan aquí` : undefined}
      onClick={() => void select(item.id)}
    >
      <ItemMark item={item} />
      <span className="t">{item.title}</span>
      {slices.length ? (
        <span className="age ring-c" title={`${merged} de ${slices.length} slices mergeadas`}>
          <ProgressRing done={merged} total={slices.length} />
          {merged} / {slices.length}
        </span>
      ) : (
        <Live className="age" since={item.status === 'running' && item.lastRun ? item.lastRun.startedAt : undefined} text={itemAge(item)} />
      )}
      <span className="sub">
        <PreviewTag preview={item.preview} w={w} />
        {item.spec && (
          <span
            className={`pvtag ${item.spec.working ? 'prep' : 'live'}`}
            title={item.spec.working ? 'Spec: ronin responde' : 'Spec: borrador, espera al equipo'}
          >
            spec
          </span>
        )}
        {pedido ? (
          <span className="pd-pn" title={`Del pedido P-${pedido.number} del portal`}>
            P-{pedido.number}
          </span>
        ) : null}
        <GhIcon kind={item.kind} state={item.github} repo={item.repo} />
        {itemSub(item, w)}
        {item.linear && (
          <>
            , <span className="red">{item.linear.id}</span>
          </>
        )}
        {item.linear?.project && !S.project && (
          <>
            ,{' '}
            <span className="ptag">
              <i style={{ background: projectColor(item.linear.project.id) }} />
              {item.linear.project.name}
            </span>
          </>
        )}
      </span>
      {last ? <span className="last">{last}</span> : null}
    </button>
  );
  if (!showSlices) return row;

  return (
    <div className="pgroup">
      {row}
      <div className="kids">
        {slices.map((slice) => (
          <button
            key={slice.index}
            className={`kid ${hit && slice.prNumber === hit ? 'hit' : ''}`}
            data-id={item.id}
            aria-current={isSlicePage(item, slice, S.sel)}
            title={
              slice.issue
                ? `Abrir la slice ${slice.index + 1}`
                : slice.prNumber !== null
                  ? `Abrir ${w.change.the} ${w.change.ref(slice.prNumber)}`
                  : slice.index === working
                    ? `ronin la está implementando: abrir ${w.issue.ref(item.number ?? '')}`
                    : undefined
            }
            onClick={() => void openSliceOf(item, slice)}
          >
            <SliceMark slice={slice} repo={item.repo} working={slice.index === working} />
            <span className="t">
              {slice.index + 1}. {slice.title}
            </span>
            <span className="age">{slice.prNumber ? w.change.ref(slice.prNumber) : slice.index === working ? 'corriendo' : ''}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
