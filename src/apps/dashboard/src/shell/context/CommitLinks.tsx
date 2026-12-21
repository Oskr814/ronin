import type { MouseEvent, ReactNode } from 'react';
import { COMMIT_HASH } from '@ui/components/conversation/commit-link.js';
import { showCommit } from '@apps/dashboard/src/pages/item/files/components/ChangesPanel.js';

// A change's commit in what ronin said (linkCommit): Archivos opens on it, on this page.
export function CommitLinks({ item, children }: { item: string | null; children: ReactNode }) {
  const open = (e: MouseEvent) => {
    const href = (e.target as HTMLElement).closest('a')?.getAttribute('href');
    if (!item || !href?.startsWith(COMMIT_HASH)) return;

    e.preventDefault();
    showCommit(item, href.slice(COMMIT_HASH.length));
  };

  return (
    <div className="commit-links" onClick={open}>
      {children}
    </div>
  );
}
