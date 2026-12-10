import { useState } from 'react';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import type { SpecPrototype, SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { SpecWorking } from '@apps/dashboard/src/pages/item/SpecWorking.js';

// A prototype of the spec in HTML and CSS (#931): its page in an isolated
// frame, on a desk or a phone; while its first version is written, what
// ronin is doing; while it changes, the last version and that it changes.
// «Ajustar en vivo» opens it whole in a tab, with the chat over it.

export function PrototypePage({ p, session }: { p: SpecPrototype; session: SpecSession }) {
  const [phone, setPhone] = useState(false);
  const going = p.status === 'queued' || p.status === 'running';
  const file = `assets/prototipo-${p.n}.html`;

  if (p.version === 0) {
    if (p.status === 'failed') return <p className="bad">No salió: {p.error ?? 'no se pudo escribir'}. Se puede volver a pedir en la conversación.</p>;

    return <SpecWorking steps={[]} since={p.createdAt} />;
  }

  return (
    <>
      {p.message && <Md text={p.message} repo={session.repo} />}
      {p.error && !going && <p className="bad">El último cambio no salió: {p.error}.</p>}
      <div className="pv-bar">
        <button type="button" className={`btn-s${phone ? '' : ' on'}`} aria-pressed={!phone} onClick={() => setPhone(false)}>
          Escritorio
        </button>
        <button type="button" className={`btn-s${phone ? ' on' : ''}`} aria-pressed={phone} onClick={() => setPhone(true)}>
          Teléfono
        </button>
        <span className="sp" />
        {going && (
          <span className="typing">
            <span className="dot live" /> ronin lo cambia…
          </span>
        )}
        {session.status !== 'closed' && (
          <button type="button" className="btn-s" onClick={() => window.open(`/api/spec/${encodeURIComponent(session.id)}/prototypes/${p.n}/live`, '_blank')}>
            Ajustar en vivo ↗
          </button>
        )}
      </div>
      <div className="pv-frame">
        <iframe
          sandbox=""
          className={phone ? 'phone' : undefined}
          title={`Prototipo ${p.n}`}
          src={`/api/spec/${encodeURIComponent(session.id)}/prototypes/${p.n}/html?v=${p.version}`}
        />
      </div>
      <div className="pv-file">
        HTML y CSS en <code>{file}</code>, sin tocar el código de la aplicación
      </div>
    </>
  );
}
