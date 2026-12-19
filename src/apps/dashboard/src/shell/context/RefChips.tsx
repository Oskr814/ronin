import { dropChatRef, lightRef, refKey, refLabel, refTitle, type ShownRef } from '@apps/dashboard/src/lib/chat/refs.js';

// What a message points at (#1080), a chip each: a comment, or lines of a
// file. In the box, each can be taken out; hovering one lights it on the page.
export function RefChips({ refs, item, removable = false }: { refs: ShownRef[]; item: string | null; removable?: boolean }) {
  if (!refs.length) return null;

  return (
    <div className={`refs${removable ? ' crefs' : ''}`}>
      {refs.map((r) => {
        const key = refKey(r);
        const label = refLabel(r);

        return (
          <span
            key={key}
            className={`ref ${r.kind}`}
            title={refTitle(r)}
            onMouseEnter={() => lightRef(key)}
            onMouseLeave={() => lightRef(null)}
            onFocus={() => lightRef(key)}
            onBlur={() => lightRef(null)}
          >
            {r.kind === 'code' ? <CodeIcon /> : r.kind === 'preview' || r.kind === 'prototype' ? <PreviewIcon /> : <CommentIcon />}
            <span>{label}</span>
            {removable && (
              <button
                type="button"
                aria-label={`Quitar ${label}`}
                onClick={() => {
                  lightRef(null);
                  dropChatRef(item, key);
                }}
              >
                ×
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
}

const CodeIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M5.5 4 2 8l3.5 4M10.5 4 14 8l-3.5 4" />
  </svg>
);

// The preview's pointer (#1084), as the preview's chat draws it; a prototype's too.
const PreviewIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3 2.5 12.5 7 8.3 8.3 7 12.5z" />
  </svg>
);

const CommentIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
  </svg>
);
