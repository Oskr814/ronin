import { type ItemDetail, type SnapshotItem, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { cycleName } from '@apps/dashboard/src/shell/sidebar/Scope.js';
import { currentCycleOf } from '@apps/dashboard/src/shell/state.js';
import { endDay } from '@apps/dashboard/src/lib/format.js';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { ChipMenu } from './ChipMenu.js';
import { githubUrl } from './model.js';

// Where the item is outside of ronin, at the end of its head's state: on
// GitHub, and in its tracker with how it stands there.

export function GithubChip({ item }: { item: SnapshotItem }) {
  const w = useWords()(item.repo);
  const url = githubUrl(item);
  if (!url) return null;
  const words = item.kind === 'pr' ? w.change : w.issue;

  return <LinkChip label="GitHub" href={url} title={`${capital(words.one)} ${words.ref(item.number ?? '')}`} />;
}

const LinkChip = ({ label, href, title }: { label: string; href: string; title?: string }) => (
  <a className="chip plain" href={href} title={title} target="_blank" rel="noopener">
    {label} ↗
  </a>
);

const https = (url: string | undefined) => (url?.startsWith('https://') ? url : undefined);

// Its Linear issue (#101), another tracker's work (#501), or only the
// reference Linear left on GitHub.
export function TrackerChip({ item, d }: { item: SnapshotItem; d: ItemDetail | null | undefined }) {
  if (item.linear) return <LinearChip item={item} linear={item.linear} />;
  if (d?.work)
    return (
      <ChipMenu cls="plain" label={`${d.work.tracker} ${shortKey(d.work.key)}`} name={`Estado en ${d.work.tracker}`} href={https(d.work.url)}>
        <dl className="kv">
          <dt>Estado</dt>
          <dd>{d.work.stateName}</dd>
        </dl>
      </ChipMenu>
    );
  if (!d?.linear) return null;

  const url = https(d.linear.url);
  return url ? <LinkChip label={`Linear ${d.linear.id}`} href={url} /> : <span className="chip plain">Linear {d.linear.id}</span>;
}

function LinearChip({ item, linear: l }: { item: SnapshotItem; linear: NonNullable<SnapshotItem['linear']> }) {
  const current = l.cycle?.current ? currentCycleOf(item.repo) : null;

  return (
    <ChipMenu cls="plain" label={`Linear ${l.id}`} name="Estado en Linear" href={https(l.url)}>
      <dl className="kv">
        <dt>Estado</dt>
        <dd>{l.state.name}</dd>
        <dt>Proyecto</dt>
        <dd>{l.project ? l.project.name : '—'}</dd>
        <dt>Ciclo</dt>
        <dd>{l.cycle ? `${cycleName(l.cycle)}${current ? `, termina el ${endDay(current.endsAt)}` : ''}` : '—'}</dd>
        {l.assignee ? (
          <>
            <dt>Asignado</dt>
            <dd>{l.assignee}</dd>
          </>
        ) : null}
      </dl>
      {l.cycle?.current && item.kind === 'issue' ? (
        <p className="note">Es del ciclo actual: si no alcanzan los lugares para agentes, ronin lo toma antes que los demás.</p>
      ) : null}
    </ChipMenu>
  );
}
