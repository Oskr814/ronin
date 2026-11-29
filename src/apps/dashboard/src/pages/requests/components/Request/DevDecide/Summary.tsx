import type { Detail } from '@apps/dashboard/src/pages/requests/model.js';
import { SCOPE_NAME, type Facts } from './model.js';

// One line of its scope and its tests, and the scope the rules estimate.
export function Summary({ d, f }: { d: Detail; f: Facts }) {
  const { scope, tests, passed, failed } = f;

  return (
    <>
      {(scope || tests.length > 0) && (
        <div className="pd-dc-sum">
          {scope && (
            <>
              {scope.areas.map((a) => (
                <span key={a} className="tag">
                  {a}
                </span>
              ))}
              <span>
                {scope.files.length} {scope.files.length === 1 ? 'archivo' : 'archivos'} <span className="add">+{scope.add}</span>{' '}
                <span className="del">−{scope.del}</span>
              </span>
            </>
          )}
          {scope && tests.length > 0 && <span className="sep">·</span>}
          {passed > 0 && (
            <span className="okc">
              ✓ {passed} {passed === 1 ? 'prueba' : 'pruebas'}
            </span>
          )}
          {failed > 0 && <span className="warnc">! {failed} sin correr o en rojo</span>}
        </div>
      )}

      {/* The scope the rules give what ronin plans to touch (#739): the diff decides later. */}
      {d.technical && (
        <p className="pd-dc-scope m" title={d.technical.approach || undefined}>
          Alcance estimado: <b>{SCOPE_NAME[d.technical.scope]}</b>
          {d.technical.reasons.length ? ` · ${d.technical.reasons.join(' · ')}` : ''}
        </p>
      )}
    </>
  );
}
