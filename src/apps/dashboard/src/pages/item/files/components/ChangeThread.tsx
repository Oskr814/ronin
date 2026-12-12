import type { PrChange } from '../changes.js';
import { CHANGE, linesLabel } from '../ronin.js';
import { ChangeMsgs } from './ChangesPanel.js';

// A change asked from a selection (#960), as a thread on its lines like a
// question's: what was asked, its state, what ronin did and its commit.
// Sending or discarding it goes at the foot of the list «ronin · N».
export function ChangeThread({ item, repo, c }: { item: string; repo: string; c: PrChange }) {
  const [tone, said] = CHANGE[c.status];

  return (
    <details className="dthread asked" open data-change={c.id}>
      <summary>
        <span>Pedido a ronin, {linesLabel(c)}</span>
        <span className={`chip ${tone}`}>{said}</span>
      </summary>
      <ChangeMsgs c={c} repo={repo} item={item} onLines />
    </details>
  );
}
