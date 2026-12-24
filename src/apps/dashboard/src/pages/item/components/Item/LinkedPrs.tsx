import { useWords, type ItemDetail, type SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { openSlice } from '@apps/dashboard/src/shell/state.js';
import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { capital, type Words } from '@apps/dashboard/src/lib/words.js';

// The changes linked by hand to an issue of another tracker (#945), any
// number of them (#956): each one's tab, the list that takes their place
// from the fourth, and the ones closed without merging, under the issue.

type Linked = NonNullable<ItemDetail['linked']>[number];

const stateOf = (p: Linked) => (p.state === 'open' && p.draft ? 'draft' : p.state);
const STATE: Record<string, string> = { open: 'abierto', draft: 'borrador', merged: 'mergeado', closed: 'cerrado' };

// What's said of it next to its number: its state, and who replaced it.
export function linkedState(p: Linked, w: Words): string {
  if (p.replacedBy !== undefined) return `reemplazado por ${w.change.ref(p.replacedBy)}`;

  return [STATE[stateOf(p)], p.author ? `de ${p.author}` : ''].filter(Boolean).join(', ');
}

// One of them in its own tab: what GitHub says of it, and its page, where
// its description and its files are.
export function LinkedPrTab({ item, pr }: { item: SnapshotItem; pr: Linked }) {
  const w = useWords()(item.repo);
  const ref = w.change.ref(pr.number);

  return (
    <div className="page">
      <a className="other" href={pr.url} target="_blank" rel="noopener">
        {pr.title ?? ref}{' '}
        <span className="m">
          {capital(w.change.one)} {ref} ↗
        </span>
      </a>
      <div className="meta">
        <GhIcon kind="pr" state={stateOf(pr)} repo={item.repo} />
        <span className="chip plain">{linkedState(pr, w)}</span>
        {pr.branch ? <span className="m">{pr.branch}</span> : null}
      </div>
      <p className="m">Vinculado a mano: ronin no lo trabaja. Su descripción y sus archivos están en su página.</p>
      <p>
        <button className="btn-s" onClick={() => void openSlice(item, pr.number)}>
          Abrir {ref}
        </button>
      </p>
    </div>
  );
}

// From the fourth, all of them in one tab, as the slices of a spec.
export function LinkedPrList({ item, linked }: { item: SnapshotItem; linked: Linked[] }) {
  const w = useWords()(item.repo);

  return (
    <div className="page">
      <div className="kidsx">
        {linked.map((p) => (
          <div key={p.number} className={`sl ${p.state === 'closed' ? 'pending' : ''}`}>
            <GhIcon kind="pr" state={stateOf(p)} repo={item.repo} />
            <button className="slt" title={`Abrir ${w.change.the} ${w.change.ref(p.number)}`} onClick={() => void openSlice(item, p.number)}>
              {w.change.ref(p.number)} {p.title ?? ''}
            </button>
            <a href={p.url} target="_blank" rel="noopener">
              ↗
            </a>
            <small>{linkedState(p, w)}</small>
          </div>
        ))}
      </div>
    </div>
  );
}

// The ones closed without merging, under the issue: each one, and the one
// that replaced it.
export function ClosedLinked({ item, linked }: { item: SnapshotItem; linked: Linked[] }) {
  const w = useWords()(item.repo);
  const closed = linked.filter((p) => p.state === 'closed');
  if (!closed.length) return null;

  return (
    <p className="m">
      {closed
        .map((p) => `${w.change.ref(p.number)} se cerró sin mergear${p.replacedBy !== undefined ? `, reemplazado por ${w.change.ref(p.replacedBy)}` : ''}.`)
        .join(' ')}
    </p>
  );
}

// With more than one open, when the issue moves on in its tracker.
export function openLinkedFact(linked: Linked[], w: Words, tracker: string | null): string | null {
  const open = linked.filter((p) => p.state === 'open').length;
  if (open < 2) return null;

  return `${open} ${w.change.many} abiertos: el issue avanza${tracker ? ` en ${tracker}` : ''} cuando se mergee el último`;
}
