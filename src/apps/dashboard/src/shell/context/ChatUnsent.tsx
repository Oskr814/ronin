import { useQuery } from '@tanstack/react-query';
import { Unsent } from '@ui/components/conversation/Unsent.js';
import { showDoc } from '@apps/dashboard/src/shell/hooks.js';
import { unsentCount, usePrChanges } from '@apps/dashboard/src/pages/item/files/changes.js';
import { chooseCommit, UNSENT } from '@apps/dashboard/src/pages/item/files/commits.js';
import { uncoverPage } from '../state/chat.js';
import { detailQuery } from '../state/reading.js';

// Over the chat's box, how many changes asked of ronin aren't sent yet. They
// are sent or discarded in one place, Archivos' bar, beside what's sent
// (#1280): «Ver» opens it, and takes the chat off it where it covers it.
export function ChatUnsent({ item }: { item: string }) {
  const detail = useQuery({ ...detailQuery(item), enabled: false }).data;
  const open = detail?.pr?.state === 'OPEN';
  const count = unsentCount(usePrChanges(item, open).data);
  if (!open || !count) return null;

  const see = () => {
    chooseCommit(item, UNSENT, null);
    showDoc(item, 'files');
    uncoverPage();
  };

  return (
    <Unsent
      count={count}
      see={
        <button type="button" className="link" onClick={see}>
          Ver
        </button>
      }
    />
  );
}
