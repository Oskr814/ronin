import { useQuery } from '@tanstack/react-query';
import { Unsent } from '@ui/components/conversation/Unsent.js';
import { showDoc, useKnownItem } from '@apps/dashboard/src/shell/hooks.js';
import { unsentCount, usePrChanges } from '@apps/dashboard/src/pages/item/files/changes.js';
import { chooseCommit, UNSENT } from '@apps/dashboard/src/pages/item/files/commits.js';
import { UnsentActions } from '@apps/dashboard/src/pages/item/files/components/UnsentActions.js';
import { detailQuery } from '../state/reading.js';

// Over the chat's box, the changes asked of ronin not sent yet, as the
// preview's chat shows them: «Ver» opens Archivos on them, and their owner
// sends or discards them from here too (UnsentActions, as in Archivos).
export function ChatUnsent({ item }: { item: string }) {
  const repo = useKnownItem(item)?.repo ?? item.split('#')[0]!;
  const detail = useQuery({ ...detailQuery(item), enabled: false }).data;
  const open = detail?.pr?.state === 'OPEN';
  const count = unsentCount(usePrChanges(item, open).data);
  if (!open || !count) return null;

  const see = (
    <button
      type="button"
      className="link"
      onClick={() => {
        chooseCommit(item, UNSENT, null);
        showDoc(item, 'files');
      }}
    >
      Ver
    </button>
  );

  return (
    <Unsent count={count} see={see}>
      <UnsentActions item={item} repo={repo} />
    </Unsent>
  );
}
