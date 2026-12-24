import { type ReactNode } from 'react';
import { useProjectColor, useRepoColor, useShell, useSnapshot, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { currentCycleOf } from '@apps/dashboard/src/shell/state.js';
import { endDay } from '@apps/dashboard/src/lib/format.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { XplHead } from '../explorations/model.js';
import { DecidedNote, DecideDrop, type Decide } from './Decide.js';
import { Chips, entryRun, GhPill, itemRef, runEntries, runNames, runsOf, type ItemPage } from './model.js';
import { ReviewPanel, type Review } from './Review.js';
import { FollowButton } from '@apps/dashboard/src/lib/follows.js';
import { groupSlices, sliceOfPage, slicesFact, workingSlice } from '@apps/dashboard/src/shell/sidebar/SliceMark.js';
import { ChecksChip } from './components/Item/ChecksChip.js';
import { SliceCrumb, SliceNeeds } from './components/Item/SliceChips.js';
import { openLinkedFact } from './components/Item/LinkedPrs.js';
import { StateChip } from './components/Item/StateChip.js';
import { TrackerChip } from './components/Item/TrackerChips.js';

// The head of an item's page (#85): what it is, its buttons (the next step
// and Acciones, components/Head/HeadButtons.tsx), and where it stands. An
// exploration PR's page is its app's (#155), headed as the app's.

// The project and cycle in Linear (#101), for a repo with a Linear key.
function LinearChips({ v }: { v: ItemPage }) {
  const projectColor = useProjectColor();
  const l = v.item.linear;
  if (!l) return null;
  const current = l.cycle?.current ? currentCycleOf(v.item.repo) : null;

  return (
    <>
      {l.project ? (
        <span className="chip plain">
          <i className="pdot" style={{ background: projectColor(l.project.id), margin: 0 }} />
          {l.project.name}
        </span>
      ) : (
        <span className="chip plain">sin proyecto</span>
      )}
      {l.cycle ? (
        <span className={`chip ${l.cycle.current ? 'run' : 'plain'}`} title={current ? `Termina el ${endDay(current.endsAt)}` : undefined}>
          {l.cycle.name || `Ciclo ${l.cycle.number}`}
          {l.cycle.current ? ', el actual' : ''}
        </span>
      ) : (
        <span className="chip plain">sin ciclo</span>
      )}
    </>
  );
}

// Waiting has no chip of its own (#1231): what it waits for says it (a
// review, the notice of a quota or a block), not «esperando a alguien».
const STATE_CHIP: Record<string, [string, string]> = {
  running: ['run', 'trabajando'],
  blocked: ['crit', 'bloqueado'],
};

export function Head({
  v,
  actions,
  decide,
  review,
  run,
  preview,
}: {
  v: ItemPage;
  actions: ReactNode;
  decide: Decide;
  review: Review;
  // What runs or waits on it, or when its last run was (RunChip).
  run?: ReactNode;
  // Its preview, with what its tab showed under ▾ (#1082).
  preview?: ReactNode;
}) {
  const shell = useShell();
  const repoColor = useRepoColor();
  const snap = useSnapshot();
  const { item } = v;
  const w = useWords()(item.repo);
  // A slice's page (its PR's, or its issue's since #1002) says whose and which one, and goes back to its issue.
  const sliced = sliceOfPage(snap, item.id);
  const spec = sliced?.issue;
  const slice = sliced?.slice;
  // Another slice of the same issue going on: its run hangs on the issue.
  const working = spec ? workingSlice(spec) : null;
  const other = working !== null && working !== slice?.index ? spec?.slices?.find((s) => s.index === working) : undefined;
  const d = v.detail?.data;
  if (v.exploration) {
    return (
      <XplHead
        r={v.exploration}
        pill={
          <>
            <GhPill item={item} d={d} />
            <ChecksChip item={item} />
            <TrackerChip item={item} d={d} />
          </>
        }
        buttons={actions}
      />
    );
  }
  const prDoc = d?.pr;
  // A part's page (#1231): the list has the spec, not its parts, so its PR
  // is read from the page's own copy.
  const pr =
    item.pr ??
    (prDoc?.state === 'OPEN'
      ? { number: prDoc.number, reviewDecision: prDoc.reviewDecision ?? '', isDraft: prDoc.isDraft === true, author: prDoc.author }
      : undefined);
  // GitHub's title once read: the list's falls back to "Issue #N" for one closed long ago.
  const title = (item.kind === 'issue' ? (d?.issue?.title ?? d?.work?.title) : item.kind === 'pr' ? prDoc?.title : undefined) || item.title;
  const pending = v.files.pending.length;
  // For an issue, what's said about its PR is said with the PR's number.
  const ofPr = item.kind === 'issue' && pr ? `#${pr.number}: ` : '';
  // The run going on has its own chip, which says which one: «trabajando» would repeat it.
  const runs = runsOf(v);
  const running = runs.length > 0 && entryRun(runs, runEntries(runs)[0]).state === 'running';
  const said = (item.paused && item.status === 'waiting') || (running && item.status === 'running');
  const chips: Array<[string, string]> = STATE_CHIP[item.status] && !said ? [STATE_CHIP[item.status]] : [];
  // Paused by a person (#973): who and why, in the notice under the head.
  if (item.paused) chips.push(['idle', 'pausado']);
  if (prDoc?.mergeable === 'CONFLICTING') chips.push(['crit', `${ofPr}conflictos con ${prDoc.baseRefName}`]);
  // After the checks' chip.
  const reviewed: Array<[string, string]> = [];
  if (pr?.reviewDecision === 'APPROVED') reviewed.push(['ok', `${ofPr}aprobado`]);
  else if (pr?.reviewDecision === 'CHANGES_REQUESTED') reviewed.push(['warn', `${ofPr}cambios pedidos`]);
  // It didn't block the PR (#491): it's said here, and Acciones asks for it again.
  if (d?.internalReviewFailed) reviewed.push(['warn', `${ofPr}la review interna no corrió`]);
  // Its PR waits for a review (the list's note says so, #1231): said as who it waits for, its number is its tab's.
  const reviewing = pr?.number ?? (item.kind === 'pr' ? item.number : undefined);
  const waitsReview = reviewing !== undefined && item.note === `esperando review en #${reviewing}` && item.status !== 'running' && !item.paused;
  // A spec with parts (#1231): its PR is its part's, whose page tells its review. Its own says which part waits, and its checks with the part's number.
  const parts = item.kind === 'issue' && groupSlices(item).length > 0;
  const waiting = parts && pr ? item.slices?.find((s) => s.prNumber === pr.number) : undefined;
  // Whether it merges on its own once ready, which the PR's tab no longer says (#1231).
  if (prDoc?.state === 'OPEN' && prDoc.autoMerge) reviewed.push(['ok', `${ofPr}auto-merge activo`]);
  if (parts) reviewed.length = 0;
  if (waitsReview) reviewed.unshift(['warn', waiting ? `la parte ${waiting.index + 1} espera tu review` : 'espera tu review']);
  const facts: string[] = [];
  const merged = slicesFact(item);
  if (merged) facts.push(merged);
  // A draft is the chip of its state (#1198).
  const drafted = pr?.isDraft && !parts && item.note === `#${pr.number} en borrador`;
  if (item.note && item.status !== 'running' && !item.paused && !waitsReview && !drafted) facts.push(item.note);
  if (item.kind === 'pr' && pr?.author) facts.push(`de ${pr.author}`);
  const several = openLinkedFact(d?.linked ?? [], w, d?.work?.tracker ?? null);
  if (several) facts.push(several);
  // The list decides it (#1081).
  const decides = v.heads.length > 0;
  return (
    <div className="head">
      <div className="crumb">
        <i style={{ background: repoColor(item.repo) }} />
        <span className="crumb-r">{item.repo} ·</span>
        {spec && slice ? (
          <SliceCrumb issue={spec} slice={slice} own={item.kind === 'issue'} />
        ) : item.kind === 'pr' ? (
          capital(w.change.one)
        ) : item.kind === 'issue' ? (
          capital(w.issue.one)
        ) : (
          'Tarea'
        )}
        {(item.kind === 'issue' || item.kind === 'pr') && <FollowButton entry={{ item: item.id, kind: item.kind, repo: item.repo, title }} />}
      </div>
      <div className="row">
        <h1>
          {title}
          {(item.number !== undefined || item.key) && (
            <>
              {' '}
              <span className="n">{itemRef(item, runNames.kind, w)}</span>
            </>
          )}
        </h1>
        <div className="hbtns">
          {actions}
          <DecideDrop v={v} decide={decide} />
          {review.p?.at === 'head' && <ReviewPanel v={v} review={review} />}
        </div>
      </div>
      <div className="state">
        <StateChip v={v} decide={decide} parts={parts} />
        {spec && slice && <SliceNeeds issue={spec} slice={slice} />}
        {spec && other && (
          <button className="chip run goped" title={`${other.title}: abrir ${w.issue.ref(spec.number ?? '')}`} onClick={() => shell.openItem(spec.id)}>
            En curso: parte {other.index + 1}
          </button>
        )}
        {d?.pedido && (
          <button className="chip plain goped" title={d.pedido.title} onClick={() => shell.openRequest(d.pedido!.number)}>
            del pedido P-{d.pedido.number}
          </button>
        )}
        <LinearChips v={v} />
        <Chips chips={chips} />
        <ChecksChip item={item} prefix={waiting ? `parte ${waiting.index + 1}: ` : ofPr} />
        <Chips chips={reviewed} />
        {decides && pending > 0 && <span className="chip run">✎ {pending} en Archivos</span>}
        {facts.map((f, i) => (
          <span key={i}>{f}</span>
        ))}
        {run}
        {!parts && preview}
        <TrackerChip item={item} d={d} />
      </div>
      <DecidedNote id={item.id} repo={item.repo} />
    </div>
  );
}
