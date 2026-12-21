import type { SpecConversation } from '@apps/dashboard/src/lib/spec.js';
import { Card } from '@ui/components/conversation/Card.js';

// The spec's prototypes in HTML (#931, #1141), pinned above its chat, always
// in view: each one with its version and the button that opens it whole,
// with the chat over it. Among the messages, one shows only while its first
// version is written, or if it didn't come out.

const livePage = (session: string, n: number) => `/api/spec/${encodeURIComponent(session)}/prototypes/${n}/live`;

export function SpecPins({ spec }: { spec: SpecConversation | undefined }) {
  const session = spec?.session;
  const pinned = (spec?.prototypes ?? []).filter(isPinned);
  if (!session || !pinned.length) return null;

  return (
    <div className="ctx-pins">
      {pinned.map((p) => (
        <Card
          key={p.n}
          className="spec-pin"
          data-prototype={p.n}
          title={<span title={p.message ?? undefined}>{`Prototipo ${p.n}${p.message ? ` · ${firstLine(p.message)}` : ''}`}</span>}
          sub={<span>{going(p) ? '· ronin lo cambia…' : `· v${p.version}`}</span>}
          actions={
            <button type="button" className="btn-s primary" onClick={() => window.open(livePage(session.id, p.n), '_blank')}>
              {session.status === 'closed' ? 'Ver en vivo ↗' : 'Editar en vivo ↗'}
            </button>
          }
        />
      ))}
    </div>
  );
}

const going = (p: { status: string }) => p.status === 'queued' || p.status === 'running';

// What ronin says of it, its first line without Markdown: what names it.
const firstLine = (text: string) =>
  text
    .split('\n')
    .find((l) => l.trim())!
    .replace(/[*_`#>]/g, '')
    .trim();

// A prototype page with a version (#931): it goes in the pins. One made on
// the app before (#801) stays among the messages, with its pairs.
export const isPinned = (p: { version: number; shots?: unknown[] }) => p.version > 0;
