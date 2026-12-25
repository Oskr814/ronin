import { useEffect, useRef } from 'react';
import { useNow } from '@ui/time.js';
import { useProgress } from '@apps/dashboard/src/lib/programs/progress.js';
import { isGoing, usePrograms, type Program as ProgramData } from '@apps/dashboard/src/lib/programs/query.js';
import { mb, retryText } from '@apps/dashboard/src/lib/programs/text.js';
import { Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import { TourTip } from '@apps/dashboard/src/pages/settings/components/Tour/TourTip.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';

// An agent's program on its page (#1381), before its connections: nothing is
// downloaded until someone asks. Leaving the page doesn't stop it.

function Going({ p, onCancel }: { p: ProgramData; onCancel: () => void }) {
  const { bar, amount } = useProgress(p);
  // The one ronin started has an account waiting for it: it would start again.
  const cancel = p.auto ? null : (
    <button className="btn-s" onClick={onCancel}>
      Cancelar
    </button>
  );

  return <Row label={`Instalando ${p.name}`} desc={amount} ctl={cancel} wide={bar} />;
}

export function Program({ kind }: { kind: string }) {
  const { of, install, cancel } = usePrograms();
  const change = useChange();
  const shell = useShell();
  // Drawn again as the minutes go by.
  useNow();
  const p = of(kind);

  // Said once, to whoever sees it end.
  const before = useRef(p?.step);
  useEffect(() => {
    if (p?.step === 'installed' && before.current && before.current !== 'installed') shell.toast(`${p.name} quedó instalado.`);
    before.current = p?.step;
  }, [p?.step, p?.name, shell]);

  if (!p) return null;

  const start = (text: string) => (
    <button
      className="btn-s primary"
      onClick={() =>
        void change(
          () => install(kind),
          (message) => `No se pudo instalar. ${message}`,
        )
      }
    >
      {text}
    </button>
  );
  const stop = () =>
    void change(
      () => cancel(kind),
      (message) => `No se pudo cancelar. ${message}`,
    );

  return (
    <>
      {p.step === 'installed' ? null : isGoing(p) ? (
        <TourTip step="agent" title="Se está instalando">
          Sigue aunque salgas de esta página.
        </TourTip>
      ) : (
        <TourTip step="agent" title={`Instala ${p.name}`}>
          Se descarga una sola vez.
        </TourTip>
      )}
      <Sec title="Instalación">
        {isGoing(p) ? (
          <Going p={p} onCancel={stop} />
        ) : p.step === 'failed' ? (
          <Row
            label={`No se pudo instalar ${p.name}`}
            desc={
              <>
                <span className="conn-crit">{p.why}</span> {retryText(p.retryAt)}
              </>
            }
            ctl={start('Volver a intentar')}
          />
        ) : p.step === 'missing' ? (
          <Row
            label={`Hace falta instalar ${p.name}`}
            desc={
              <>
                Versión {p.version} · {mb(p.bytes)} MB ·{' '}
                <a href={p.page} target="_blank" rel="noreferrer">
                  Ver en npm
                </a>
              </>
            }
            ctl={start('Instalar')}
          />
        ) : (
          <Row
            label={p.name}
            desc={
              <>
                <span className="ok-t">● Instalado</span> · versión {p.version}
              </>
            }
            ctl={null}
          />
        )}
      </Sec>
    </>
  );
}
