import { RunDot } from '@apps/dashboard/src/lib/runs.js';
import { unfollowIt, useFollows, type Follow } from '@apps/dashboard/src/lib/follows.js';
import { useWords } from '../hooks.js';
import { itemById, openRequest, repoShort, S, select } from '../state.js';
import { itemRef } from './itemText.js';

// One of what the person follows (Siguiendo): the item as the sidebar has
// it now when it's there, else as it was when followed.
function FollowRow({ f }: { f: Follow }) {
  const w = useWords()(f.repo);
  const known = f.kind === 'request' ? undefined : itemById(f.item);
  const listed = Boolean(known && S.snap?.items.some((i) => i.id === f.item));
  const n = f.kind === 'request' ? Number(f.item.slice(2)) : null;
  const current = n !== null ? S.page === 'pedido' && S.ped.n === n : S.sel === f.item;
  const ref = n !== null ? f.item : known ? itemRef(known, w) : f.item.split('#')[1] ? `#${f.item.split('#')[1]}` : f.item.split('/').pop();
  return (
    <div className="follow-row">
      <button
        className="item"
        data-id={f.item}
        aria-current={current}
        onClick={() => (n !== null ? openRequest(n) : void select(f.item, f.kind === 'pr' ? 'pr' : 'issue'))}
      >
        {known ? <RunDot state={known.status} still={current} /> : <span className="dot pending" aria-hidden="true" />}
        {/* Its title now when the sidebar lists it; one only known by its id has none yet. */}
        <span className="t">{(listed && known?.title) || f.title || ref}</span>
        <span className="sub">
          {n !== null ? <span className="pd-pn">{ref}</span> : ref} · {repoShort(f.repo)}
        </span>
      </button>
      <button className="unfollow" title="Dejar de seguir" aria-label={`Dejar de seguir ${f.title || ref}`} onClick={() => void unfollowIt(f.item)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>
  );
}

// What the person follows, atop the tree; searching, the ones that match.
export function Following({ q }: { q: string }) {
  const follows = useFollows();
  const shown = q ? follows.filter((f) => `${f.title} ${f.item}`.toLowerCase().includes(q)) : follows;
  if (!shown.length) return null;
  return (
    <>
      <div className="grp">
        <span>Siguiendo</span>
        <span className="n">{shown.length}</span>
      </div>
      {shown.map((f) => (
        <FollowRow key={f.item} f={f} />
      ))}
    </>
  );
}
