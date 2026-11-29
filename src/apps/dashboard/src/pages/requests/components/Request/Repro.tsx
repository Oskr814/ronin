import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { firstName, REPRODUCTIONS, type Detail, type Reproduction } from '@apps/dashboard/src/pages/requests/model.js';
import { Patch } from './Patch.js';
import { Thumbs } from './Thumbs.js';

// Where a try left it: ronin fixes it, the person answers, or the team.
function goes(d: Detail, t: Reproduction, last: boolean, w: Words): [string, string, string] {
  if (!last) return ['', 'Siguiente intento', `${d.bug!.reproductions.length} de ${REPRODUCTIONS}`];
  if (d.status === 'awaiting-dev') return ['warn', 'Equipo', 'decide si ronin hace el arreglo'];
  if (['fixing', 'done'].includes(d.status) && t.fix === 'small') return ['ok', 'ronin', `hace el arreglo; un dev aprueba ${w.change.the}`];
  if (d.status === 'asking' || d.status === 'thinking' || d.status === 'reproducing') return ['warn', `${firstName(d.person)}`, 'le preguntó lo que necesita'];
  if (d.status === 'cancelled') return ['', 'Nadie', 'cancelado'];
  return ['', 'Equipo', d.issue ? `issue #${d.issue.number}` : d.work ? `issue ${d.work.key}` : 'va a abrir el issue'];
}

function Out({ label, text, cls }: { label: string; text?: string; cls: string }) {
  return text ? (
    <div className="pd-out">
      <div className="lab">
        <span className={`chip ${cls}`}>{label}</span>
      </div>
      <pre>{text}</pre>
    </div>
  ) : null;
}

// A reported error's tries (#137), newest first: what ronin did, its test
// red and green, its images and its diff.
export function Repro({ d }: { d: Detail }) {
  const w = useWords()(d.repo);
  const tries = d.bug?.reproductions ?? [];
  if (!tries.length) {
    return (
      <div className="pd-doc">
        {d.bug?.steps && (
          <>
            <h4>Cómo reproducirlo, según ronin</h4>
            <p>{d.bug.steps}</p>
          </>
        )}
        <p className="note">{d.status === 'reproducing' ? 'ronin todavía no termina el primer intento.' : 'Todavía no hay intentos.'}</p>
      </div>
    );
  }
  return (
    <>
      {tries
        .slice()
        .reverse()
        .map((t, i) => {
          const test = t.test;
          const [goTone, goWho, goWhat] = goes(d, t, i === 0, w);
          const shown = d.messages.find((m) => m.id === t.messageId);
          return (
            <section key={t.round} className="pd-repro">
              <h4>
                Intento {t.round} · {when(t.at)}
              </h4>
              <div className="pd-vc">
                <div className={t.reproduced ? 'ok' : 'warn'}>
                  <span className="k">Reproducción</span>
                  <b>{t.reproduced ? '✓ Reproducido' : '✕ No se reprodujo'}</b>
                  <span className="m">con datos de prueba</span>
                </div>
                <div className={test?.red ? (test.green ? 'ok' : 'crit') : ''}>
                  <span className="k">Test</span>
                  <b>{!test ? 'Sin test' : !test.red ? 'Sin test rojo' : test.green ? 'Rojo → verde' : 'Rojo'}</b>
                  <span className="m">{test ? (test.kind === 'e2e' ? 'e2e' : 'directo en la capa') : '—'}</span>
                </div>
                <div className={goTone}>
                  <span className="k">Ahora</span>
                  <b>{goWho}</b>
                  <span className="m">{goWhat}</span>
                </div>
              </div>
              <div className="pd-doc">
                {t.steps.length > 0 && (
                  <>
                    <h4>Lo que hizo ronin</h4>
                    <ol>
                      {t.steps.map((s, k) => (
                        <li key={k}>{s}</li>
                      ))}
                    </ol>
                  </>
                )}
                {t.summary && (
                  <>
                    <h4>{t.reproduced ? 'Causa' : 'Lo que sospecha ronin'}</h4>
                    <p>{t.summary}</p>
                  </>
                )}
                {t.fix === 'big' && t.reason && (
                  <>
                    <h4>Por qué el arreglo no es pequeño</h4>
                    <p>{t.reason}</p>
                  </>
                )}
                {shown && <Thumbs d={d} m={shown} />}
                {test && (
                  <>
                    <h4>El test</h4>
                    <p>
                      <code>{test.name}</code>
                      {test.file && (
                        <>
                          {' '}
                          en <code>{test.file}</code>
                        </>
                      )}
                      {test.command && (
                        <>
                          <br />
                          <span className="m">{test.command}</span>
                        </>
                      )}
                    </p>
                    {!test.red && <p className="m">No falla con datos de prueba: no prueba el error, es lo que se intentó.</p>}
                    <div className="pd-tdd">
                      <Out label={test.red ? 'Rojo' : 'Salida'} text={test.redOutput} cls={test.red ? 'crit' : ''} />
                      {test.green && <Out label="Verde" text={test.greenOutput} cls="ok" />}
                    </div>
                  </>
                )}
                {t.patch && (
                  <>
                    <h4>Diff {t.fix === 'small' ? '(el test y el arreglo de prueba)' : '(el test)'}</h4>
                    <Patch n={d.number} of="reproduction" round={t.round} />
                  </>
                )}
              </div>
            </section>
          );
        })}
    </>
  );
}
