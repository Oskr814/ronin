import type { ReactNode } from 'react';
import type { Decision } from './useDecision.js';
import { MoreActions } from '@apps/dashboard/src/lib/MoreActions.js';

// The decisions a dev can take: for a big one, its spec or not doing it;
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

  if (big)
    return (
      <div className="acts">
        {talking ? (
          opens
        ) : (
          <button className="btn-s primary" onClick={() => setOpen('spec')} disabled={!item}>
            Pedir un spec
          </button>
        )}
        <button className="btn-s" onClick={decline}>
          No hacerlo
        </button>
        {!talking && <span className="m">El pedido sigue cuando se mergea su spec: se implementa en partes en el mismo issue.</span>}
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
