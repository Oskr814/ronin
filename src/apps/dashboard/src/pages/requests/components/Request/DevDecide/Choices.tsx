import type { ReactNode } from 'react';
import type { Decision } from './useDecision.js';
import { MoreActions } from '@apps/dashboard/src/lib/MoreActions.js';

// The decisions a dev can take: for a big one, seeing how big it is in the
// chat first (#1467), its spec, doing it directly or not doing it;
// otherwise deploying it, with a review, another way, or not doing it.
export function Choices({
  big,
  canDeploy,
  item,
  opens,
  asks,
  dec,
}: {
  big: boolean;
  canDeploy: boolean;
  item?: string | null;
  opens?: ReactNode;
  asks: string[];
  dec: Decision;
}) {
  const { talking, setOpen, setReason, setApproach } = dec;

  const decline = () => {
    setOpen('decline');
    setReason('');
  };

  if (big && !talking)
    return (
      <div className="acts">
        <button className="btn-s primary" onClick={() => void dec.scope()}>
          Ver el alcance
        </button>
        <MoreActions
          start
          items={[
            { id: 'spec', label: 'Pedir un spec', help: 'Se conversa antes de hacerlo.', disabled: !item, onPick: () => setOpen('spec') },
            { id: 'direct', label: 'Hacerlo directo', help: 'Se trabaja ya en su issue, sin un spec.', disabled: !item, onPick: () => setOpen('direct') },
            { id: 'decline', label: 'No hacerlo', help: 'Se cierra con el motivo que escribas.', danger: true, onPick: decline },
          ]}
        />
      </div>
    );

  if (big)
    return (
      <div className="acts">
        {opens}
        <button className="btn-s" onClick={decline}>
          No hacerlo
        </button>
      </div>
    );

  return (
    <div className="acts">
      <button className="btn-s primary" onClick={() => setOpen('review')}>
        Aprobar con revisión
      </button>
      <MoreActions
        start
        items={[
          {
            id: 'deploy',
            label: 'Aprobar y desplegar',
            help: canDeploy ? 'Va a producción sin que nadie revise el código.' : 'Hace falta el permiso para desplegar este repositorio.',
            disabled: !canDeploy,
            onPick: () => setOpen('deploy'),
          },
          {
            id: 'redirect',
            label: 'Hacerlo de otra forma',
            help: 'Escribes cómo, y se rehace la propuesta.',
            onPick: () => {
              setOpen('redirect');
              setApproach('');
            },
          },
          { id: 'decline', label: 'No hacerlo', help: 'Se cierra con el motivo que escribas.', danger: true, onPick: decline },
        ]}
      />
      {asks.length ? (
        <span className="m">Lo que respondas en «Antes de aprobar» va en el issue y se sigue al hacerlo; sin respuesta, se hace como se propuso.</span>
      ) : null}
    </div>
  );
}
