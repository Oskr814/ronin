import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useRepoColor, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { TRACKER_KEY } from '@apps/dashboard/src/shell/state.js';
import { Row, Sec, useChange } from './parts.js';
import type { RepoBranch, Workspaces as WorkspacesData } from './model.js';
import type { Data } from './Settings.js';

// The workspaces' list as the server says it, and what changes it.
export const KEY = ['settings', 'workspaces'];

const BRANCH_HINT = 'La rama base es la principal del repositorio, si no escribes otra.';

const BRANCHES_KEY = ['settings', 'repo-branches'];

export function useWorkspaces() {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  // What the server answers is the list as it is now; the integrations and
  // the notice read it again.
  const put = (next: WorkspacesData) => {
    queryClient.setQueryData(KEY, next);
    void queryClient.invalidateQueries({ queryKey: ['settings', 'integrations'] });
    void queryClient.invalidateQueries({ queryKey: BRANCHES_KEY });
    // A repo added, taken out or moved changes which tracker its issues go to.
    void queryClient.invalidateQueries({ queryKey: TRACKER_KEY });
  };
  return { shell, change, put };
}

const otherThanMain = (changes: string, branch: string, main: string) => `Los ${changes} van contra ${branch}, no contra la principal, ${main}.`;

// Where a repo's changes go (#1437), and what to look at if that isn't
// its main branch or it doesn't have it.
function BranchNote({ of, changes }: { of: RepoBranch; changes: string }) {
  if (of.found === false)
    return (
      <span className="warn-t">
        La rama {of.branch} no existe en el repositorio.{of.main ? ` La principal es ${of.main}.` : ''} Cámbiala en su configuración, en Rama base.
      </span>
    );
  if (of.main && of.main !== of.branch) return <span className="warn-t">{otherThanMain(changes, of.branch, of.main)}</span>;
  if (of.main) return <>Rama principal: {of.main}</>;

  return <>Rama base: {of.branch}. No se pudo comprobar en el repositorio.</>;
}

// What the notice says of the branch of a repo just added.
function addedBranch({ back, branch, main }: NonNullable<WorkspacesData['added']>, changes: string): string {
  if (branch && main && branch !== main) return ` ${otherThanMain(changes, branch, main)}`;
  if (back) return '';

  return branch ? ` Los ${changes} van contra ${branch}.` : ' No se pudo leer su rama principal: revisa la rama base en su configuración.';
}

// A workspace's repos (#662), on its code integration's page: each opens
// its settings or is taken out of ronin, and a new one is added and cloned.
// A repo is in one workspace only (#713): to have it in another, it's taken
// out here and added there, with its works and requests.
export function WorkspaceRepos({ data, slug }: { data: Data; slug: string }) {
  const { shell, change, put } = useWorkspaces();
  const repoColor = useRepoColor();
  const words = useWords();
  // A new repo's name and where to clone it (#662): before any early return, as every hook.
  const [newRepo, setNewRepo] = useState('');
  const [newPath, setNewPath] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const branches = useQuery({
    queryKey: [...BRANCHES_KEY, slug],
    queryFn: () => ok(client.api.settings.workspaces[':slug'].repos.branches.$get({ param: { slug } })),
  });
  const list = data.workspaces;
  const w = list?.workspaces.find((x) => x.slug === slug);
  if (!list || !w) return null;
  const param = { slug };
  // A new repo of ronin's (#662), cloned where it goes; and one taken out.
  const addRepo = () =>
    change(async () => {
      const repo = newRepo.trim();
      const next = (await ok(
        client.api.settings.workspaces[':slug'].repos.add.$post({
          param,
          json: { repo, ...(newPath.trim() ? { path: newPath.trim() } : {}), ...(newBranch.trim() ? { branch: newBranch.trim() } : {}) },
        }),
      )) as unknown as WorkspacesData;
      put(next);
      setNewRepo('');
      setNewPath('');
      setNewBranch('');
      const branch = next.added ? addedBranch(next.added, words(repo).change.many) : '';
      shell.toast(
        next.added?.back
          ? `Listo: ${repo} vuelve a ${w.name}, con sus trabajos y pedidos.${branch}`
          : `Listo: ${repo} está en ${w.name}. Se está clonando en ${next.added?.path ?? 'su carpeta'}; su configuración se abre desde su nombre.${branch}`,
      );
    });
  const removeRepo = (repo: string) =>
    change(async () => {
      if (
        !confirm(
          `¿Quitar ${repo} de ${w.name}? Se deja de trabajar en él. Su historial y su clon se quedan: si lo agregas otra vez, aquí o en otro workspace, vuelve con sus trabajos y pedidos.`,
        )
      )
        return;
      put((await ok(client.api.settings.workspaces[':slug'].repos.remove.$post({ param, json: { repo } }))) as unknown as WorkspacesData);
      shell.toast(`Listo: ${repo} ya no está en ${w.name}.`);
    });
  return (
    <Sec
      title="Repositorios"
      lead="Un repositorio está en un solo workspace. Para pasarlo a otro, quítalo aquí y agrégalo allá: llega con sus trabajos y pedidos. Su configuración se abre desde su nombre."
    >
      {w.repos.map((repo) => (
        <Row
          key={repo}
          label={
            <a
              href={`/ajustes/workspaces/${slug}/${repo}`}
              data-ajwsrepo={repo}
              onClick={(event) => {
                event.preventDefault();
                shell.openSettings('workspaces', `${slug}/${repo}`);
              }}
            >
              <i className="aj-sq" style={{ background: repoColor(repo) }} />
              {repo}
            </a>
          }
          desc={branches.data?.branches?.[repo] ? <BranchNote of={branches.data.branches[repo]} changes={words(repo).change.many} /> : null}
          ctl={
            <span className="aj-ctl-row">
              <button type="button" className="btn-s" data-ajwsremove={repo} onClick={() => void removeRepo(repo)}>
                Quitar
              </button>
            </span>
          }
        />
      ))}
      <Row
        label="Repositorio nuevo"
        desc={
          data.workspaces?.reposDir
            ? `owner/nombre. Se clona en ${data.workspaces.reposDir}/owner/nombre/repo. ${BRANCH_HINT}`
            : `owner/nombre, y dónde clonarlo en el servidor (una ruta absoluta). ${BRANCH_HINT}`
        }
        ctl={
          <span className="aj-ctl-row">
            <input
              className="aj-in mono"
              id="ajws-new-repo"
              aria-label="Repositorio nuevo"
              placeholder="acme/tienda"
              value={newRepo}
              onChange={(e) => setNewRepo(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newRepo.trim()) void addRepo();
              }}
            />
            {data.workspaces?.reposDir ? null : (
              <input
                className="aj-in mono"
                id="ajws-new-path"
                aria-label="Dónde clonarlo"
                placeholder="/srv/repos/tienda"
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
              />
            )}
            <input
              className="aj-in mono"
              id="ajws-new-branch"
              aria-label="Rama base"
              placeholder="rama principal"
              value={newBranch}
              onChange={(e) => setNewBranch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newRepo.trim()) void addRepo();
              }}
            />
            <button type="button" className="btn-s primary" data-ajwsnew disabled={!newRepo.trim()} onClick={() => void addRepo()}>
              Agregar
            </button>
          </span>
        }
      />
      {!w.repos.length ? <Row label="Sin repositorios" ctl={<span className="aj-ro">—</span>} /> : null}
    </Sec>
  );
}
