import { useSession } from '@apps/dashboard/src/shell/hooks.js';
import { chosen, plural, type Detail, type Form } from '@apps/dashboard/src/pages/meetings/model.js';

export function ApproveBar({
  d,
  f,
  busy,
  anyCreated,
  onApprove,
  onDiscard,
}: {
  d: Detail;
  f: Form;
  busy: boolean;
  anyCreated: boolean;
  onApprove: () => void;
  onDiscard: () => void;
}) {
  const session = useSession();
  if (!session.can(d.repo, 'aprobar'))
    return (
      <div className="reu-approve">
        <div className="sum">Lo que propone esta reunión lo aprueba alguien con permiso para aprobar en este repositorio.</div>
      </div>
    );
  const { projects, issues, comments } = chosen(d, f);
  const parts = [
    projects ? plural(projects, 'proyecto', 'proyectos') : '',
    issues ? plural(issues, 'issue', 'issues') : '',
    comments ? plural(comments, 'comentario', 'comentarios') : '',
  ].filter(Boolean);
  const what = parts.length ? parts.join(', ').replace(/, ([^,]*)$/, ' y $1') : 'nada';
  return (
    <div className="reu-approve">
      <div className="sum">
        Crear <b>{what}</b>
        <small>
          A tu nombre ({session.me}): los issues y los comentarios en GitHub con tu sesión{projects ? '; el proyecto en Linear con la key del repositorio' : ''}
          .
        </small>
      </div>
      <button className="btn-s primary" disabled={busy || !parts.length} onClick={onApprove}>
        {busy ? 'Creando…' : 'Crear seleccionados'}
      </button>
      <button className="btn-s" disabled={busy} onClick={onDiscard}>
        Descartar {anyCreated ? 'el resto' : 'todo'}
      </button>
    </div>
  );
}
