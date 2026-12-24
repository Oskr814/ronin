import { type SnapshotItem, useShell, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';

// The work goes on, but its issue has no assignee in the tracker (#1371):
// nobody said who its responsible is there, or the tracker didn't take them.
export function Unassigned({ item }: { item: SnapshotItem }) {
  const shell = useShell();
  const me = useSnapshot().me;
  const unassigned = item.unassigned;
  if (!unassigned) return null;

  const { tracker, reason, responsible, who } = unassigned;
  const mine = !responsible?.login || responsible.login.toLowerCase() === me.toLowerCase();
  const why =
    reason === 'rejected'
      ? `${tracker} no aceptó a ${who ?? responsible?.name ?? 'la persona responsable'}: puede faltar un permiso, o no se le pueden asignar issues.`
      : mine
        ? `Falta indicar quién eres en ${tracker}.`
        : `${responsible?.name} no ha indicado quién es en ${tracker}.`;

  return (
    <div className="blockbar calm" role="status">
      <div className="why">
        <b>Sin asignar en {tracker}.</b> {why} El trabajo sigue igual.
      </div>
      {mine && (
        <button className="btn-s" onClick={() => shell.openSettings('perfil')}>
          Abrir Perfil
        </button>
      )}
    </div>
  );
}
