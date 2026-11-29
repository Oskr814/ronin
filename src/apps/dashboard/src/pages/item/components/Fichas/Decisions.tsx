import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import type { FichaActionId, FichaStatus } from '@apps/dashboard/src/pages/item/fichas.js';

export function Decisions({
  repo,
  status,
  menu,
  setMenu,
  act,
  toggleLista,
}: {
  repo: string;
  status: FichaStatus;
  menu: boolean;
  setMenu: (open: boolean) => void;
  act: (action: FichaActionId) => void;
  toggleLista: () => void;
}) {
  const w = useWords()(repo);
  if (status === 'rechazada' || status === 'aprobada') return null;
  const marked = status === 'lista';
  const button = (action: FichaActionId) => (e: React.MouseEvent) => {
    e.stopPropagation();
    act(action);
  };
  return (
    <span className="decide">
      {status !== 'esperando' && (
        <button
          className="btn-s ok"
          data-flista
          aria-pressed={marked}
          title={marked ? `Se aprueba al aprobar ${w.change.the}. Clic para deshacer.` : `Queda para aprobar: se aprueba al aprobar ${w.change.the}.`}
          onClick={toggleLista}
        >
          {marked ? '✓ Para aprobar' : '✓ Aprobar'} <kbd>a</kbd>
        </button>
      )}
      <button className="btn-s hide-m" data-fact="cambios" onClick={button('cambios')}>
        Pedir cambios <kbd>c</kbd>
      </button>
      <button className="btn-s danger" data-fact="rechazar" onClick={button('rechazar')}>
        Rechazar <kbd>r</kbd>
      </button>
      <span className="actions">
        <button
          className="btn-s"
          id="fmore"
          aria-haspopup="menu"
          aria-expanded={menu}
          aria-label="Más acciones"
          onClick={(e) => {
            e.stopPropagation();
            setMenu(!menu);
          }}
        >
          <span className="hide-m">Más ▾</span>
          <span className="only-m" aria-hidden="true">
            ⋯
          </span>
        </button>
        {menu && (
          <div className="menu fmenu" role="menu">
            <button role="menuitem" className="only-m" onClick={button('cambios')}>
              <b>Pedir cambios</b>
              <small>ronin corrige la propuesta y, si hace falta, rehace el después.</small>
            </button>
            <button role="menuitem" data-fact="desarrollar" onClick={button('desarrollar')}>
              <b>Desarrollar ya</b>
              <small>Abre ahora el issue de esta ficha, asignado a ronin, sin esperar a aprobar {w.change.the}.</small>
            </button>
            <button role="menuitem" data-fact="issue" onClick={button('issue')}>
              <b>Pedir un issue aparte</b>
              <small>Algo que surge de esta ficha pero no es su propuesta.</small>
            </button>
            <button role="menuitem" data-fact="pregunta" onClick={button('pregunta')}>
              <b>Preguntarle a ronin</b>
              <small>Responde en el hilo, sin tocar la ficha.</small>
            </button>
          </div>
        )}
      </span>
    </span>
  );
}
