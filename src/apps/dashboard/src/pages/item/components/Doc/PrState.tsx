import { Chips, type Doc } from '@apps/dashboard/src/pages/item/model.js';

// Where a PR stands, on its tab (an issue's PR included): how it ended, and
// who approved it or asked for changes. Open, its checks, its review and its
// conflicts are the head's (#1231): the tab doesn't say them again.
export function PrState({ doc }: { doc: Doc }) {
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
  const by = (state: string) => (doc.decisions ?? []).filter((x) => x.state === state).map((x) => x.author);
  const approved = by('APPROVED');
  const changes = by('CHANGES_REQUESTED');
  const chips: Array<[string, string]> = [];
  if (changes.length) chips.push(['warn', `cambios pedidos por ${changes.join(', ')}`]);
  else if (approved.length)
    chips.push([
      doc.reviewDecision === 'REVIEW_REQUIRED' ? 'warn' : 'ok',
      `aprobado por ${approved.join(', ')}${doc.reviewDecision === 'REVIEW_REQUIRED' ? ', faltan aprobaciones' : ''}`,
    ]);
  if (!chips.length) return null;

  return (
    <div className="prstate">
      <Chips chips={chips} />
    </div>
  );
}
