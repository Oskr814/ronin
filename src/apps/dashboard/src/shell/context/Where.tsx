import type { ChatPartView, ChatThreadView } from '@apps/api/dashboard/chat/types.js';
import type { ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import { GhIcon, ghLabel } from '@apps/dashboard/src/lib/github.js';
import { repoShort } from '@apps/dashboard/src/lib/format.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { useKnownItem, useShell, useSnapshot, useWords, type SnapshotItem } from '../hooks.js';
import { Menu } from './Menu.js';

// What the chat is about, on the left of the line under its box: the page
// the person writes from. In a spec's chat (#1209) it's the part, with how it
// stands; elsewhere the item. Ronin's branch isn't there: nobody does
// anything with it here, and Cambiar's menu and the change's page have it.

export const partHere = (thread: ChatThreadView): ChatPartView | undefined => thread.parts.find((p) => p.key === thread.here);

export function PartIcon({ part, repo }: { part: ChatPartView; repo?: string }) {
  if (part.state === 'discarded') return <GhIcon kind="issue" state="not_planned" repo={repo} />;
  if (part.closed) return <GhIcon kind="issue" state="completed" repo={repo} />;

  return <GhIcon kind={part.open ? 'pr' : 'issue'} state="open" repo={repo} />;
}

// «#14», «!14», «ENG-12»: the item as its integration names it.
export function refOf(id: string, known: SnapshotItem | undefined, w: Words): string {
  if (known?.kind === 'pr') return w.change.ref(known.number ?? '');
  if (known?.kind === 'issue') return known.number !== undefined ? w.issue.ref(known.number) : (known.key ?? '');

  return id.includes('#') ? `#${id.split('#').at(-1)}` : (id.split('/').at(-1) ?? id);
}

export function Where({ item, view }: { item: string | null; view: ChatView }) {
  const known = useKnownItem(item ?? '');
  const words = useWords();
  const { repos } = useSnapshot();
  const repo = view.repo ?? undefined;
  const here = view.thread && partHere(view.thread);
  if (here)
    return (
      <span className="at">
        <PartsMenu thread={view.thread!} here={here} repo={repo} />
      </span>
    );
  if (item) {
    const w = words(view.repo ?? '');
    const label = known?.github ? ghLabel(known.kind, known.github, w) : undefined;

    return (
      <span className="cmi at" title="La página desde la que escribes">
        {known?.github && <GhIcon kind={known.kind} state={known.github} repo={repo} />}
        <span className="t">
          {refOf(item, known, w)}
          {label ? ` · ${label.toLowerCase()}` : ''}
        </span>
      </span>
    );
  }
  // The workspace's: which repository it reads, when there's more than one.
  if (!view.repo || repos.length < 2) return null;

  return (
    <span className="cmi" title={`El repositorio en el que lee ronin: ${view.repo}`}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      </svg>
      <span className="t">{repoShort(view.repo)}</span>
    </span>
  );
}

// In a spec's chat, the part the page is of opens the others: the same chat,
// from another page.
function PartsMenu({ thread, here, repo }: { thread: ChatThreadView; here: ChatPartView; repo?: string }) {
  const shell = useShell();
  const total = here.key === 'spec' ? '' : ` de ${thread.total}`;
  const now = `${here.name}${total} · ${here.says}`;

  return (
    <Menu
      label={`La página desde la que escribes: ${now}`}
      title={`${now}. La página desde la que escribes; púlsala para ir a otra parte`}
      button={
        <>
          <PartIcon part={here} repo={repo} />
          {/* In a narrow column its state is in the icon, and here in the title. */}
          <span className="t">
            {here.name}
            <span className="tot">{total}</span>
            <span className="says"> · {here.says}</span>
          </span>
          <svg className="chev" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </>
      }
    >
      {(close) => (
        <div className="cpop cmenu parts" role="menu" aria-label="Ir a otra parte">
          {thread.parts.map((part) => (
            <button
              key={part.key}
              type="button"
              role="menuitemradio"
              aria-checked={part.key === here.key}
              // Without a page yet: its issue isn't in the tracker.
              disabled={!part.page}
              onClick={() => {
                close();
                if (part.page && part.key !== here.key) shell.openItem(part.page);
              }}
            >
              <b>
                {part.name} · {part.title}
              </b>
              <span className="d">
                <PartIcon part={part} repo={repo} />
                {part.says}
              </span>
            </button>
          ))}
        </div>
      )}
    </Menu>
  );
}
