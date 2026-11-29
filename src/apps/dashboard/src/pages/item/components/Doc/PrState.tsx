import type { SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { checksChip, Chips, type Doc } from '@apps/dashboard/src/pages/item/model.js';

// Where a PR stands, on its tab (an issue's PR included): open or how it
// ended, its review and who approved it or asked for changes, auto-merge,
// checks and conflicts — what was only on GitHub.
export function PrState({ item, doc }: { item: SnapshotItem; doc: Doc }) {
  if (doc.state === 'MERGED')
    return (
      <div className="prstate">
        <span className="chip ok">mergeado</span>
      </div>
    );
  if (doc.state === 'CLOSED')
    return (
      <div className="prstate">
        <span className="chip idle">cerrado sin mergear</span>
      </div>
    );
  // The sidebar's read of the PR: its checks, and a review just sent.
  const live = item.pr?.number === doc.number ? item.pr : null;
  const decision = live?.reviewDecision || doc.reviewDecision;
  const by = (state: string) => (doc.decisions ?? []).filter((x) => x.state === state).map((x) => x.author);
  const approved = by('APPROVED');
  const changes = by('CHANGES_REQUESTED');
  const chips: Array<[string, string]> = [doc.isDraft ? ['idle', 'draft'] : ['run', 'abierto']];
  if (decision === 'CHANGES_REQUESTED') chips.push(['warn', changes.length ? `cambios pedidos por ${changes.join(', ')}` : 'cambios pedidos']);
  else if (decision === 'APPROVED') chips.push(['ok', approved.length ? `aprobado por ${approved.join(', ')}` : 'aprobado']);
  else if (approved.length) chips.push(['warn', `aprobado por ${approved.join(', ')}${decision === 'REVIEW_REQUIRED' ? ', faltan aprobaciones' : ''}`]);
  else chips.push(['plain', decision === 'REVIEW_REQUIRED' ? 'falta la aprobación' : 'sin aprobar']);
  chips.push(doc.labels.includes('ronin:auto-merge') ? ['ok', 'auto-merge activo'] : ['plain', 'sin auto-merge']);
  const checks = checksChip(live?.checks);
  if (checks) chips.push(checks);
  if (doc.mergeable === 'CONFLICTING') chips.push(['crit', `conflictos con ${doc.baseRefName}`]);
  return (
    <div className="prstate">
      <Chips chips={chips} />
    </div>
  );
}
