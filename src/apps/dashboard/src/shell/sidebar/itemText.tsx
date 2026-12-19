import { Fragment, type ReactNode } from 'react';
import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { clock, runKind } from '@apps/dashboard/src/lib/runs.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { short } from '@ui/time.js';
import type { Item } from '../state.js';
import { groupSlices } from './SliceMark.js';

// What a sidebar row says of its item: its reference, its age, its last
// word and the line under its title.

// In its repo's words (#611): «#12», «pull request #12».
export function itemRef(item: Item, w: Words) {
  // A work of another tracker has no issue number: its key (ENG-12, #501).
  // One with a number is the repo's own on GitHub: «#12», even where the
  // workspace's tracker names its issues by key (Linear, JIRA).
  if (item.kind === 'issue') return item.number !== undefined ? `#${item.number}` : (item.key ?? '');
  if (item.kind === 'pr') return `${w.change.one} ${w.change.ref(item.number ?? '')}`;
  return item.lastRun ? runKind(item.lastRun) : '';
}

export function itemAge(item: Item) {
  const run = item.lastRun;
  if (item.status === 'running' && run) return clock(Date.now() - Date.parse(run.startedAt));
  if (item.status === 'blocked' && item.block) return short(Date.now() - Date.parse(item.block.at));
  return run ? short(Date.now() - Date.parse(run.endedAt ?? run.startedAt)) : '';
}
export function itemLast(item: Item) {
  // A spec being talked over (#772): where it stands, not the last run's step.
  if (item.spec && item.note) return item.note;
  if (item.status === 'running') return item.lastRun?.lastStep ?? '';
  if (item.status === 'blocked') return item.paused ? 'pausado · bloqueado' : (item.block?.reason ?? 'bloqueado');
  if (item.note) return item.note;
  return item.lastRun?.lastStep ?? '';
}

// An issue with an open PR shows it with GitHub's PR icon (open or draft)
// right after its own number.
export function itemSub(item: Item, w: Words): ReactNode[] {
  const parts: ReactNode[] = [itemRef(item, w)];
  if (item.kind === 'issue' && item.pr)
    parts.push(
      <span className="ipr">
        <GhIcon kind="pr" state={item.pr.isDraft ? 'draft' : 'open'} repo={item.repo} />
        {w.change.ref(item.pr.number)}
        {item.pr.author && item.pr.author !== 'ronin-agent' ? ` de ${item.pr.author}` : ''}
      </span>,
    );
  const slices = groupSlices(item);
  if (slices.length) parts.push(`${slices.filter((s) => s.status === 'merged').length} de ${slices.length} slices`);
  else if (item.kind === 'pr' && item.pr?.author && item.pr.author !== 'ronin-agent') parts.push(`de ${item.pr.author}`);
  else if (item.kind !== 'other' && !item.pr && item.lastRun) parts.push(runKind(item.lastRun));
  return parts.filter(Boolean).flatMap((part, i) => (i ? [', ', <Fragment key={i}>{part}</Fragment>] : [<Fragment key={i}>{part}</Fragment>]));
}
