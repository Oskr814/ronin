import type { ChatThreadView } from '@apps/api/dashboard/chat/types.js';
import { useKnownItem, useWords } from '../hooks.js';
import { refOf } from './Where.js';

export function ChatTitle({ thread, repo }: { thread: ChatThreadView; repo: string | null }) {
  const known = useKnownItem(thread.item);
  const words = useWords();

  return (
    <div className="ctx-title" title={thread.title}>
      {thread.title} <span>{refOf(thread.item, known, words(repo ?? ''))}</span>
    </div>
  );
}
