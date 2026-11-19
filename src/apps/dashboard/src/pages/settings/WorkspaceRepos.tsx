import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useRepoColor, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Row, Sec, useChange } from './parts.js';
import type { Workspaces as WorkspacesData } from './model.js';
import type { Data } from './Settings.js';

// The workspaces' list as the server says it, and what changes it.
export const KEY = ['settings', 'workspaces'];

export function useWorkspaces() {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  // What the server answers is the list as it is now; the integrations and
  // the notice read it again.
  const put = (next: WorkspacesData) => {
    queryClient.setQueryData(KEY, next);
    void queryClient.invalidateQueries({ queryKey: ['settings', 'integrations'] });
  };
  return { shell, change, put };
}

// A workspace's repos (#662), on its code integration's page: each opens
// its settings, moves to another workspace or is taken out of ronin; one of
// another workspace comes in, and a new one is added and cloned.
export function WorkspaceRepos({ data, slug }: { data: Data; slug: string }) {
  const { shell, change, put } = useWorkspaces();
  const repoColor = useRepoColor();
  // A new repo's name and where to clone it (#662): before any early return, as every hook.
  const [newRepo, setNewRepo] = useState('');
  const [newPath, setNewPath] = useState('');
  const list = data.workspaces;
  const w = list?.workspaces.find((x) => x.slug === slug);
  if (!list || !w) return null;
  const others = list.workspaces.filter((x) => x.slug !== slug);
  const param = { slug };
  const move = (repo: string, to: string, toName: string) =>
    change(async () => {
      const next = (await ok(client.api.settings.workspaces[':slug'].repos.$post({ param: { slug: to }, json: { repo } }))) as unknown as WorkspacesData;
      put(next);
      const active = next.moved?.active ?? 0;
      shell.toast(
        active
          ? `Listo: ${repo} está en ${toName}. Sus ${active} trabajo${active === 1 ? '' : 's'} abierto${active === 1 ? '' : 's'} siguen ahí, con su issue.`
          : `Listo: ${repo} está en ${toName}.`,
      );
    });
  // A new repo of ronin's (#662), cloned where it goes; and one taken out.
  const addRepo = () =>
    change(async () => {
      const repo = newRepo.trim();
      const next = (await ok(
        client.api.settings.workspaces[':slug'].repos.add.$post({ param, json: { repo, ...(newPath.trim() ? { path: newPath.trim() } : {}) } }),
      )) as unknown as WorkspacesData;
      put(next);
      setNewRepo('');
      setNewPath('');
      shell.toast(
        next.added?.back
          ? `Listo: ${repo} vuelve a ronin, como estaba.`
          : `Listo: ${repo} está en ${w.name}. Se está clonando en ${next.added?.path ?? 'su carpeta'}; su configuración se abre desde su nombre.`,
      );
    });
  const removeRepo = (repo: string) =>
    change(async () => {
      if (!confirm(`¿Quitar ${repo} de ronin? Deja de trabajar en él. Su historial y su clon se quedan, y si lo agregas otra vez vuelve como estaba.`)) return;
      put((await ok(client.api.settings.workspaces[':slug'].repos.remove.$post({ param, json: { repo } }))) as unknown as WorkspacesData);
      shell.toast(`Listo: ${repo} ya no está en ronin.`);
    });
  const elsewhere = others.flatMap((x) => x.repos.map((repo) => ({ repo, from: x })));
  return (
    <Sec
      title="Repositorios"
      lead="Un repositorio está en un solo workspace. Al moverlo se lleva sus trabajos y pedidos, y su cuenta de Claude si este no la tenía. Su configuración se abre desde su nombre."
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
          ctl={
            <span className="aj-ctl-row">
              {others.length ? (
                <select
                  className="aj-in"
                  aria-label={`Mover ${repo} a`}
                  data-ajwsmove={repo}
                  value=""
                  onChange={(event) => {
                    const to = others.find((o) => o.slug === event.target.value);
                    if (to) void move(repo, to.slug, to.name);
                  }}
                >
                  <option value="">Mover a…</option>
                  {others.map((o) => (
                    <option key={o.slug} value={o.slug}>
                      {o.name}
                    </option>
                  ))}
                </select>
              ) : null}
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
            ? `owner/nombre. Se clona en ${data.workspaces.reposDir}/owner/nombre/repo.`
            : 'owner/nombre, y dónde clonarlo en el servidor (una ruta absoluta).'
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
            <button type="button" className="btn-s primary" data-ajwsnew disabled={!newRepo.trim()} onClick={() => void addRepo()}>
              Agregar
            </button>
          </span>
        }
      />
      {elsewhere.length ? (
        <Row
          label="Agregar un repositorio"
          desc="De otro workspace."
          ctl={
            <select
              className="aj-in"
              aria-label="Agregar un repositorio"
              data-ajwsadd
              value=""
              onChange={(event) => {
                if (event.target.value) void move(event.target.value, slug, w.name);
              }}
            >
              <option value="">Elegir…</option>
              {elsewhere.map(({ repo, from }) => (
                <option key={repo} value={repo}>
                  {repo} ({from.name})
                </option>
              ))}
            </select>
          }
        />
      ) : null}
      {!w.repos.length && !elsewhere.length ? <Row label="Sin repositorios" ctl={<span className="aj-ro">—</span>} /> : null}
    </Sec>
  );
}
