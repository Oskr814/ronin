import { Chips, type Doc } from '@apps/dashboard/src/pages/item/model.js';
import { PrBranches } from './PrBranches.js';

// Where a PR stands, on its tab (an issue's PR included): its branches
// (PrBranches), how it ended, and who approved it or asked for changes. Open, its checks, its review and its
// conflicts are the head's (#1231): the tab doesn't say them again.
export function PrState({ doc }: { doc: Doc }) {
  const chips = chipsOf(doc);
  const branches = doc.headRefName && doc.baseRefName;
  if (!chips.length && !branches) return null;

  return (
    <div className="prstate">
      <PrBranches doc={doc} />
      <Chips chips={chips} />
    </div>
  );
}

function chipsOf(doc: Doc): Array<[string, string]> {
  if (doc.state === 'MERGED') return [['ok', 'mergeado']];
  if (doc.state === 'CLOSED') return [['idle', 'cerrado sin mergear']];

  const by = (state: string) => (doc.decisions ?? []).filter((x) => x.state === state).map((x) => x.author);
  const approved = by('APPROVED');
  const changes = by('CHANGES_REQUESTED');
  if (changes.length) return [['warn', `cambios pedidos por ${changes.join(', ')}`]];
  if (!approved.length) return [];

  const missing = doc.reviewDecision === 'REVIEW_REQUIRED';

  return [[missing ? 'warn' : 'ok', `aprobado por ${approved.join(', ')}${missing ? ', faltan aprobaciones' : ''}`]];
}
