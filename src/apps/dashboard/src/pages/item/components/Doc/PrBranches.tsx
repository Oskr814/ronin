import { CopyButton } from '@apps/dashboard/src/lib/CopyButton.js';
import type { Doc } from '@apps/dashboard/src/pages/item/model.js';

// Where a PR goes and where it comes from (#1350), as GitHub says it: the
// base first, an arrow, and its own branch, to copy. A base that isn't the
// repository's main branch (a part stacked on another) stands out.
export function PrBranches({ doc }: { doc: Doc }) {
  const { headRefName: head, baseRefName: base, mainBranch } = doc;
  if (!head || !base) return null;

  const other = mainBranch !== undefined && base !== mainBranch;
  const title = `De ${head} a ${base}${other ? `, que no es la rama principal (${mainBranch})` : ''}`;

  return (
    <span className="pr-refs" title={title}>
      <span className="sr">{title}</span>
      <code className={other ? 'not-main' : undefined} aria-hidden="true">
        {base}
      </code>
      <span aria-hidden="true">←</span>
      <code aria-hidden="true">{head}</code>
      <CopyButton text={head} label="Copiar la rama" />
    </span>
  );
}
