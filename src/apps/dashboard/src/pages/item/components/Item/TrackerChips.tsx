import { type ItemDetail, type SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { ChipMenu } from './ChipMenu.js';

// Where the item is outside of ronin, at the end of its head's state: in
// its tracker, with how it stands there. GitHub's link is in its tab (Doc.tsx).

const LinkChip = ({ label, href, title }: { label: string; href: string; title?: string }) => (
  <a className="chip plain" href={href} title={title} target="_blank" rel="noopener">
    {label} ↗
  </a>
);

const https = (url: string | undefined) => (url?.startsWith('https://') ? url : undefined);

// Only for what its Issue tab doesn't link to: an issue or a pull request of
// GitHub that is also in Linear (#101), or that only has the reference Linear
// left on it. A tracker's own issue has its link and its state in its tab.
export function TrackerChip({ item, d }: { item: SnapshotItem; d: ItemDetail | null | undefined }) {
  if (!d || (item.kind === 'issue' && d.work && !d.issue)) return null;

  if (item.linear) return <LinearChip item={item} linear={item.linear} />;
  if (d.work)
    return (
      <ChipMenu cls="plain" label={`${d.work.tracker} ${shortKey(d.work.key)}`} name={`Estado en ${d.work.tracker}`} href={https(d.work.url)}>
        <dl className="kv">
          <dt>Estado</dt>
          <dd>{d.work.stateName}</dd>
        </dl>
      </ChipMenu>
    );
  if (!d.linear) return null;

  const url = https(d.linear.url);
  return url ? <LinkChip label={`Linear ${d.linear.id}`} href={url} /> : <span className="chip plain">Linear {d.linear.id}</span>;
}

// Its project has its own chip in the head (ProjectChip).
function LinearChip({ item, linear: l }: { item: SnapshotItem; linear: NonNullable<SnapshotItem['linear']> }) {
  return (
    <ChipMenu cls="plain" label={`Linear ${l.id}`} name="Estado en Linear" href={https(l.url)}>
      <dl className="kv">
        <dt>Estado</dt>
        <dd>{l.state.name}</dd>
        {l.assignee ? (
          <>
            <dt>Asignado</dt>
            <dd>{l.assignee}</dd>
          </>
        ) : null}
      </dl>
      {l.cycle?.current && item.kind === 'issue' ? (
        <p className="note">Es del ciclo actual: si no alcanzan los lugares para agentes, se toma antes que los demás.</p>
      ) : null}
    </ChipMenu>
  );
}
