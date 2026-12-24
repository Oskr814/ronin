import type { ReactNode } from 'react';
import type { Decision } from './useDecision.js';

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

  return big ? (
    <div className="acts">
      {!talking && (
        <button className="btn-s primary" onClick={() => setOpen('spec')} disabled={!item}>
          Pedir un spec
        </button>
      )}
      {opens}
      <button
        className="btn-s danger end"
        onClick={() => {
          setOpen('decline');
          setReason('');
        }}
      >
        No hacerlo
      </button>
      {!talking && <span className="m">El pedido sigue cuando se mergea su spec: se implementa en partes en el mismo issue.</span>}
    </div>
  ) : (
    <div className="acts">
      <button
        className="btn-s ok-solid"
        disabled={!canDeploy}
        title={canDeploy ? undefined : 'Hace falta el permiso para desplegar este repositorio'}
        onClick={() => setOpen('deploy')}
      >
        Aprobar y desplegar
      </button>
      <button className="btn-s primary" onClick={() => setOpen('review')}>
        Aprobar con revisión
      </button>
      <button
        className="btn-s"
        onClick={() => {
          setOpen('redirect');
          setApproach('');
        }}
      >
        Hacerlo de otra forma
      </button>
      <button
        className="btn-s danger"
        onClick={() => {
          setOpen('decline');
          setReason('');
        }}
      >
        No hacerlo
      </button>
      {opens}
      {asks.length ? (
        <span className="m">Lo que respondas en «Antes de aprobar» va en el issue y se sigue al hacerlo; sin respuesta, se hace como se propuso.</span>
      ) : null}
    </div>
  );
}
