import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import type { ChatPartRead, ChatPartView, ChatThreadView } from '@apps/api/dashboard/chat/types.js';
import { partKey, readChatPart } from '@apps/dashboard/src/lib/chat/api.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { useKnownItem, useShell, useWords } from '../hooks.js';
import { itemPath } from '../state/explorations.js';
import { PartIcon, refOf } from './Where.js';

// The spec and its parts that closed, at the start of its chat (#1209), and
// any other part with something said: a line each, flat. Unfolded, its summary and what was said in it, drawn like
// the rest; its number goes to its page, since there's no other chat to go to.

export function ChatParts({ item, thread, repo, draw }: { item: string; thread: ChatThreadView; repo: string; draw: (read: ChatPartRead) => ReactNode }) {
  const folded = thread.parts.filter((p) => p.closed || (p.key !== thread.here && p.messages > 0));
  if (!folded.length) return null;

  return (
    <div className="chat-parts">
      {folded.map((part) => (
        // Of this spec: another's starts folded.
        <FoldedPart key={`${thread.item}-${part.key}`} item={item} thread={thread} part={part} repo={repo} draw={draw} />
      ))}
    </div>
  );
}

const countOf = (n: number) => (n === 0 ? 'sin mensajes' : n === 1 ? '1 mensaje' : `${n} mensajes`);

function FoldedPart({
  item,
  thread,
  part,
  repo,
  draw,
}: {
  item: string;
  thread: ChatThreadView;
  part: ChatPartView;
  repo: string;
  draw: (read: ChatPartRead) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { data, error } = useQuery({ queryKey: partKey(thread.item, part.key), queryFn: () => readChatPart(item, part.key), enabled: open });

  return (
    <div className="chat-part">
      <div className="r">
        <button type="button" className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          <svg className="chev" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m9 6 6 6-6 6" />
          </svg>
          <PartIcon part={part} repo={repo} />
          <span className="t">
            {part.name} · {part.title}
          </span>
          <span className="c">{countOf(part.messages)}</span>
        </button>
        {part.page && <PageLink page={part.page} part={part} repo={repo} />}
      </div>
      {open && (
        <div className="in">
          {error && (
            <p className="ctx-err" role="alert">
              {error.message}
            </p>
          )}
          {data?.summary && (
            <div className="sum">
              <b>Resumen:</b> <Md text={data.summary} repo={repo} />
            </div>
          )}
          {data && draw(data)}
        </div>
      )}
    </div>
  );
}

function PageLink({ page, part, repo }: { page: string; part: ChatPartView; repo: string }) {
  const shell = useShell();
  const known = useKnownItem(page);
  const words = useWords();

  return (
    <a
      className="go"
      href={itemPath(page)}
      title={part.key === 'spec' ? 'Abrir la página del spec' : `Abrir la página de la parte ${part.key}`}
      onClick={(e) => {
        e.preventDefault();
        shell.openItem(page);
      }}
    >
      {refOf(page, known, words(repo))} →
    </a>
  );
}
