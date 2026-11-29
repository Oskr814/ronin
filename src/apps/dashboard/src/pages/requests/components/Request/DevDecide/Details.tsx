import type { Detail } from '@apps/dashboard/src/pages/requests/model.js';
import { Patch } from '../Patch.js';
import { paragraphs, type Facts } from './model.js';
import { Row } from './Row.js';

// The rest, folded under Detalles: what the person asked, the changes, the
// tests, the risks, the summary and the files.
export function Details({ d, f }: { d: Detail; f: Facts }) {
  const { who, repro, made, team, asked, tests, scope } = f;

  // Without its parts (an older one), what to decide is in the summary: open.
  return (
    <details className="pd-dc-more" open={!team}>
      <summary>
        Detalles: lo que pidió, {team ? 'los cambios, las pruebas, los riesgos' : 'el resumen técnico'}
        {made?.patch || scope ? ' y los archivos' : ''}
      </summary>
      {asked.length > 0 && (
        <Row label="Lo que pidió">
          {asked.map((m, i) => (
            <div key={m.id} className="pd-dc-quote">
              {m.text || '(solo imágenes)'}
              <small>
                {who} · {i === 0 ? 'al abrir el pedido' : 'después'}
              </small>
            </div>
          ))}
        </Row>
      )}
      {team?.changes.length ? (
        <Row label="Cambios">
          <ul>
            {team.changes.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </Row>
      ) : null}
      {tests.length > 0 && (
        <Row label="Pruebas">
          <ul className="pd-dc-tests">
            {tests.map((t, i) => (
              <li key={i} className={t.ok ? 'ok' : 'warn'}>
                <span className="i">{t.ok ? '✓' : '!'}</span>
                <span>{t.text}</span>
              </li>
            ))}
          </ul>
        </Row>
      )}
      {team?.risks.length ? (
        <Row label="Riesgos">
          <ul>
            {team.risks.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </Row>
      ) : null}
      {!team && (made?.summary ?? d.verdict?.summary) && (
        <Row label="Resumen técnico">
          {paragraphs(made?.summary ?? d.verdict?.summary ?? '').map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </Row>
      )}
      {(scope || made?.patch) && (
        <Row label="Archivos">
          {scope && (
            <div className="pd-dc-files">
              {scope.files.map((f) => (
                <div key={f.path}>
                  <span>{f.path}</span>
                  <span className="add">+{f.add}</span>
                  <span className="del">−{f.del}</span>
                </div>
              ))}
            </div>
          )}
          {made?.patch && (
            <div className="pd-dpatch">
              <Patch n={d.number} of={repro ? 'reproduction' : 'prototype'} round={made.round} />
            </div>
          )}
        </Row>
      )}
    </details>
  );
}
