import type { ChatMessageView, ChatThreadView } from '@apps/api/dashboard/chat/types.js';
import { Card } from '@ui/components/conversation/Card.js';
import { useShell } from '../hooks.js';
import { partHere } from './Where.js';

// On the page of something closed (the spec approved, a part merged), where
// the work goes on now (#1209). Not while it's being talked over there:
// then its last message is from this page.
export function ToCurrent({ thread, messages }: { thread: ChatThreadView; messages: ChatMessageView[] }) {
  const shell = useShell();
  const here = partHere(thread);
  const current = thread.parts.find((p) => p.key === thread.current);
  const page = current?.page;
  if (!here?.closed || !current || !page || messages.at(-1)?.part === here.key) return null;

  return (
    <Card
      title={`La parte ${current.key} está en curso`}
      actions={
        <button type="button" className="btn-s primary" onClick={() => shell.openItem(page)}>
          Ir a la parte {current.key}
        </button>
      }
    >
      <p>{current.title}</p>
    </Card>
  );
}
