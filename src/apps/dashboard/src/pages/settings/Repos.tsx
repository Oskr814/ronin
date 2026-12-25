import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useRepoColor, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { AppCard } from './components/Repo/AppCard.js';
import { Crumbs } from './components/Repo/Crumbs.js';
import { Deploys } from './components/Repo/Deploys.js';
import { ManifestCard } from './components/Repo/Manifest.js';
import { onCommit, Row, Sec, Switch, useChange } from './parts.js';
import { repoShort, type Repos } from './model.js';
import type { Data } from './Settings.js';

// A repo's settings (#174, stage 5), written into its project in the
// database (#662). In its workspace's page (#611); a repo is added there,
// in Ajustes → Workspaces.

export function RepoList({ data }: { data: Data }) {
  const shell = useShell();
  const repoColor = useRepoColor();
  const d = data.repos;
  if (!d)
    return (
      <>
        <h1>Repositorios</h1>
        <div className="empty">Cargando…</div>
      </>
    );
  const open = (repo: string) => shell.openSettings('repos', repo);
  return (
    <>
      <h1>Repositorios</h1>
      <p className="lead">
        Los repositorios supervisados, guardados en la base de datos. Lo que se cambia aquí se revisa con las mismas reglas de siempre y queda en el registro de
        Ajustes. Un repositorio se suma en Ajustes → Workspaces.
      </p>
      <div className="aj-card">
        <table className="aj-tbl">
          <thead>
            <tr>
              <th>Repositorio</th>
              <th className="hide-m">Portal</th>
              <th className="hide-m">Linear</th>
              <th className="hide-m">Despliegues</th>
              <th className="hide-m">Exploración</th>
            </tr>
          </thead>
          <tbody>
            {d.repos.map((r) => {
              const explored = r.apps
                .filter((a) => a.explore)
                .map((a) => (a.nightly ? a.id : `${a.id} (a mano)`))
                .join(', ');
              return (
                <tr
                  key={r.repo}
                  data-ajrepo-row={r.repo}
                  tabIndex={0}
                  onClick={() => open(r.repo)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') open(r.repo);
                  }}
                >
                  <td>
                    <b>
                      <i className="aj-sq" style={{ background: repoColor(r.repo) }} />
                      {r.repo}
                    </b>
                    <small className="mono">{r.baseRef ?? d.defaults.baseRef}</small>
                  </td>
                  <td className="hide-m">
                    {r.portal ? (
                      <>
                        {r.portal.name}
                        <small>{r.apps.filter((a) => a.portal).length} aplicaciones</small>
                      </>
                    ) : (
                      <span className="m">—</span>
                    )}
                  </td>
                  <td className="hide-m">{r.linear ? <span className="ok-t">● conectado</span> : <span className="m">—</span>}</td>
                  <td className="hide-m">
                    {r.deploy ? `${r.deploy.prerelease ? 'QA y producción' : 'release'}${r.deploy.auto ? ', automático' : ''}` : <span className="m">—</span>}
                  </td>
                  <td className="hide-m">{explored || <span className="m">—</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

// `workspace`: the slug of the workspace whose page it's in.
export function Repo({ data, repo, workspace }: { data: Data; repo: string; workspace?: string }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const w = useWords()(repo);
  const d = data.repos;
  const workspaceName = data.workspaces?.workspaces.find((w) => w.slug === workspace)?.name ?? workspace;
  const crumbs = <Crumbs repo={repo} workspace={workspace} workspaceName={workspaceName} />;
  const r = d?.repos.find((x) => x.repo === repo);
  if (!d)
    return (
      <>
        {crumbs}
        <div className="empty">Cargando…</div>
      </>
    );
  if (!r)
    return (
      <>
        {crumbs}
        <p className="bad">Ese repositorio no está entre los del tablero.</p>
      </>
    );
  const [owner, name] = repo.split('/');
  const save = (body: Record<string, unknown>) =>
    change(async () => {
      const { changed } = (await ok(client.api.settings.repos[':owner'][':name'].$post({ param: { owner, name }, json: body }))) as { changed: boolean };
      queryClient.setQueryData(['settings', 'repos'], (await ok(client.api.settings.repos.$get())) as unknown as Repos);
      shell.toast(changed ? 'Guardado.' : 'Sin cambios.');
    });
  // A field of the repo: empty is none, but the portal's name stays as typed.
  const field = (key: string) =>
    onCommit<HTMLInputElement | HTMLSelectElement>((el) => void save({ [key]: el.value.trim() || (key === 'portalName' ? el.value : null) }));
  return (
    <>
      {crumbs}
      <h1>{repoShort(r.repo)}</h1>
      <p className="lead">{r.repo}</p>
      <Sec title="General">
        {r.portal ? (
          <Row
            label="Nombre en el portal"
            desc="Con el que lo ve quien pide."
            ctl={
              <input
                className="aj-in"
                maxLength={80}
                data-ajr="portalName"
                defaultValue={r.portal.name}
                aria-label="Nombre en el portal"
                ref={field('portalName')}
              />
            }
          />
        ) : null}
        <Row
          label="Rama base"
          desc="De donde sale cada rama de trabajo. Vacío: la de .env."
          ctl={
            <input
              className="aj-in mono"
              data-ajr="baseRef"
              defaultValue={r.baseRef ?? ''}
              placeholder={d.defaults.baseRef}
              aria-label="Rama base"
              ref={field('baseRef')}
            />
          }
        />
        <>
          <Row
            label="Checkout"
            desc="El clon del repositorio en el servidor: sus worktrees van al lado."
            ctl={
              <input className="aj-in mono" data-ajr="productRepoPath" defaultValue={r.productRepoPath} aria-label="Checkout" ref={field('productRepoPath')} />
            }
          />
          {/* In a workspace, its agent's (#713). */}
          {workspace ? null : (
            <Row
              label="Cuenta de Claude"
              desc="La carpeta de su cuenta, si no es la global."
              ctl={
                <input
                  className="aj-in mono"
                  data-ajr="claudeConfigDir"
                  defaultValue={r.claudeConfigDir ?? ''}
                  placeholder="la global"
                  aria-label="Cuenta de Claude"
                  ref={field('claudeConfigDir')}
                />
              }
            />
          )}
        </>
      </Sec>
      <section className="aj-sec">
        <h2>Aplicaciones</h2>
        <p className="aj-d">Las que declara el manifiesto, cada una con sus ajustes.</p>
        <ManifestCard r={r} />
        {r.apps.map((a) => (
          <AppCard key={a.id} a={a} r={r} w={w} save={save} />
        ))}
      </section>
      {r.portal?.notifyTo.length ? (
        <Sec
          title="Correos del portal"
          lead={
            <>
              Lo que <code>portal.notifyTo</code> manda todavía a quien no eligió en Notificaciones. Cuando cada uno tenga su correo en el perfil, se puede
              quitar.
            </>
          }
        >
          {r.portal.notifyTo.map((mail) => (
            <Row
              key={mail}
              label={mail}
              ctl={
                <button
                  className="btn-s"
                  data-ajnotify={mail}
                  onClick={() => {
                    if (!confirm(`¿Quitar ${mail} de portal.notifyTo? Si es de alguien del equipo, recibe lo que elija en Notificaciones.`)) return;
                    void save({ notifyTo: r.portal!.notifyTo.filter((m) => m !== mail) });
                  }}
                >
                  Quitar
                </button>
              }
            />
          ))}
        </Sec>
      ) : null}
      <Sec title="Ejecución">
        <Row
          label="Tareas en paralelo"
          desc={`Los agentes de este repositorio que corren a la vez; el resto espera en su cola, que no comparte con los otros repositorios. Vacío: el general (${d.defaults.concurrency}, en Agentes).`}
          ctl={
            <>
              <input
                className="aj-num"
                type="number"
                min="1"
                step="1"
                max={d.maxConcurrency}
                data-ajconc
                defaultValue={r.concurrency ?? ''}
                placeholder={String(d.defaults.concurrency)}
                aria-label="Tareas en paralelo"
                ref={onCommit((el) => void save({ concurrency: el.value.trim() ? Number(el.value) : null }))}
              />
              <span className="aj-unit">a la vez</span>
            </>
          }
        />
      </Sec>
      <Sec title="Bitácora">
        <Row
          label="En las corridas que cambian código"
          desc={`Al atender una mención o comentarios en ${w.change.a}, arreglar lo que encontró la review interna o implementar un issue o una parte, los agentes leen y completan la bitácora del repositorio (las zonas del código, sus trampas y cómo se prueba) y la de cada aplicación que toca ${w.change.the}.`}
          ctl={
            <Switch
              on={r.knowledgeCode}
              data-ajknowledgecode=""
              label="Bitácora en las corridas que cambian código"
              onToggle={() => void save({ knowledgeCode: !r.knowledgeCode })}
            />
          }
        />
      </Sec>
      <Sec title="Merge">
        <Row
          label={`Auto-merge en los ${w.change.many} del agente`}
          desc={`Los ${w.change.many} que el agente abre para un issue salen con el auto-merge activado y se mergean apenas un dev los aprueba y CI está en verde. Desactivarlo en uno desde el tablero lo deja para mergear a mano. Apagado: solo los que alguien active desde el tablero.`}
          ctl={
            <Switch
              on={r.autoMerge}
              data-ajautomerge=""
              label={`Auto-merge en los ${w.change.many} del agente`}
              onToggle={() => void save({ autoMerge: !r.autoMerge })}
            />
          }
        />
        <Row
          label="Mergear como administrador lo aprobado en el tablero"
          desc={`En el modo personal, un ${w.change.one} tuyo se aprueba en el tablero, porque GitHub no deja aprobar el propio. Si el repositorio exige una aprobación en GitHub para mergear, se mergea como administrador. Solo funciona si tu cuenta administra el repositorio; si no, el merge queda frenado y el tablero dice por qué.`}
          ctl={
            <Switch
              on={r.mergeAsAdmin}
              data-ajmergeasadmin=""
              label="Mergear como administrador lo aprobado en el tablero"
              onToggle={() => void save({ mergeAsAdmin: !r.mergeAsAdmin })}
            />
          }
        />
      </Sec>
      <Deploys repo={repo} r={r} w={w} save={save} />
    </>
  );
}
