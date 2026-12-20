import { Md } from '@apps/dashboard/src/lib/markdown.js';
import type { SpecPrototype, SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { Working } from '@ui/components/conversation/Working.js';

// A prototype of the spec in HTML and CSS (#931): what ronin says of it, and
// the button that opens it whole in a tab, with the chat over it. The page
// itself isn't drawn in the column, too narrow for it. Once the spec ended,
// the same button opens it to look at. While its first version is written,
// what ronin is doing; while it changes, that it changes.

export function PrototypePage({ p, session }: { p: SpecPrototype; session: SpecSession }) {
  const going = p.status === 'queued' || p.status === 'running';

  if (p.version === 0) {
    if (p.status === 'failed') return <p className="bad">No salió: {p.error ?? 'no se pudo escribir'}. Se puede volver a pedir en la conversación.</p>;

    return <Working steps={[]} since={p.createdAt} />;
  }

  return (
    <>
      {p.message && <Md text={p.message} repo={session.repo} />}
      {p.error && !going && <p className="bad">El último cambio no salió: {p.error}.</p>}
      <div className="pv-bar">
        <button type="button" className="btn-s" onClick={() => window.open(`/api/spec/${encodeURIComponent(session.id)}/prototypes/${p.n}/live`, '_blank')}>
          {session.status === 'closed' ? 'Ver en vivo ↗' : 'Ajustar en vivo ↗'}
        </button>
        {going && (
          <span className="typing">
            <span className="dot live" /> ronin lo cambia…
          </span>
        )}
      </div>
    </>
  );
}
