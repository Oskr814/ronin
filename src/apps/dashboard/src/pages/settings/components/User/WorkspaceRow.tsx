import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { roleName, ROLES, type Role, type User as UserData, type WorkspaceRole } from '@apps/dashboard/src/pages/settings/model.js';
import { Row, useChange } from '@apps/dashboard/src/pages/settings/parts.js';

// Their role in a workspace, chosen here or the workspace's default, and
// the way to its Acceso for each repo.
export function WorkspaceRow({ w, admin, login, name }: { w: WorkspaceRole; admin: boolean; login: string; name: string }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const save = (role: Role | null) =>
    change(async () => {
      await ok(client.api.settings.workspaces[':slug'].access.$post({ param: { slug: w.slug }, json: { login, role } }));
      queryClient.setQueryData<UserData>(
        ['settings', 'user', login],
        (x) => x && { ...x, workspaces: x.workspaces.map((y) => (y.slug === w.slug ? { ...y, role } : y)) },
      );
      void queryClient.invalidateQueries({ queryKey: ['settings', 'users'] });
      void queryClient.invalidateQueries({ queryKey: ['settings', 'access', w.slug] });
      shell.toast('Guardado.');
    });
  const exceptions = w.exceptions ? `${w.exceptions} ${w.exceptions === 1 ? 'repositorio con su propio rol' : 'repositorios con su propio rol'}` : undefined;
  return (
    <Row
      label={w.name}
      desc={admin ? undefined : exceptions}
      ctl={
        admin ? (
          <span className="aj-ro">Todo</span>
        ) : (
          <span className="aj-ctl-row">
            <select
              className="aj-in"
              aria-label={`Rol de ${name} en ${w.name}`}
              data-ajuws={w.slug}
              value={w.role ?? ''}
              onChange={(event) => void save((event.target.value || null) as Role | null)}
            >
              <option value="">{roleName(w.default)} · por defecto</option>
              {(Object.keys(ROLES) as Role[]).map((id) => (
                <option key={id} value={id}>
                  {roleName(id)}
                </option>
              ))}
            </select>
            <button type="button" className="btn-s" data-ajuwsopen={w.slug} onClick={() => shell.openSettings('workspaces', `${w.slug}/acceso`)}>
              Por repositorio
            </button>
          </span>
        )
      }
    />
  );
}
