import { Card } from '@ui/components/conversation/Card.js';
import { canCopy, download, finish, takeShot } from '../flow.js';
import type { Report } from '../state.js';

// The screenshot, once the issue is there: GitHub takes no image from
// here, and pasting it makes the person look at it first.
export function ShotCard({ r }: { r: Report }) {
  if (!r.shot) return null;
  const how = canCopy() ? 'Copiar' : 'Descargar';

  return (
    <Card
      title="Captura con datos inventados"
      actions={
        <>
          <button type="button" className="btn-s primary" onClick={() => void takeShot(r)}>
            {r.sent?.number !== null ? `${how} y abrir el issue` : `${how} la captura`}
          </button>
          <button type="button" className="btn-s" onClick={() => finish(r)}>
            Sin captura
          </button>
        </>
      }
    >
      <a className="rep-shot" href={r.shot.url} target="_blank" rel="noopener" title="Ver la captura en grande">
        <img src={r.shot.data} alt="La pantalla, con datos inventados" />
      </a>
      {canCopy() && (
        <p className="rep-note">
          También se puede{' '}
          <button type="button" className="rep-link" onClick={() => download(r)}>
            descargar
          </button>
          .
        </p>
      )}
      {r.error && (
        <p className="ctx-err" role="alert">
          {r.error}
        </p>
      )}
    </Card>
  );
}
