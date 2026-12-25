import { useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { AddRunner } from './components/Runners/AddRunner.js';
import { CentralNode } from './components/Runners/CentralNode.js';
import { Join } from './components/Runners/Join.js';
import { useRunners, type Central, type Runner } from './components/Runners/query.js';
import { RunnerRow } from './components/Runners/RunnerRow.js';
import { Sec, useChange } from './parts.js';

// Ajustes → Workspaces → <workspace> → Runners (#1340): the machines that
// run its work, each of this workspace only, and how much of it the central
// node still does.
export function WorkspaceRunners({ slug }: { slug: string }) {
  const shell = useShell();
  const change = useChange();
  const { data, error, put } = useRunners(slug);
  const [adding, setAdding] = useState(false);
  // The code just made, to show with its command.
  const [added, setAdded] = useState<{ id: string; code: string } | null>(null);
  if (error && !data) return <p className="bad">{error.message}</p>;
  if (!data) return <div className="empty">Cargando…</div>;
  if (!data.url) return <p className="lead">En el modo personal, todo corre en esta máquina.</p>;

  const api = client.api.settings.workspaces[':slug'].runners;
  const param = (r: Runner) => ({ slug, id: r.id });

  const add = async (name: string, slots: number) => {
    const next = await ok(api.$post({ param: { slug }, json: { name, slots } }));
    put(next);
    setAdded(next.added);
    setAdding(false);
  };
  const useCentral = (use: Central) =>
    void change(async () => {
      put(await ok(api.central.$post({ param: { slug }, json: { use } })));
      shell.toast('Guardado.');
    });
  const actions = {
    install: (r: Runner) =>
      void change(async () => {
        put(await ok(api[':id{[0-9]+}'].install.$post({ param: param(r) })));
        shell.toast(`${r.name} vuelve a intentarlo en unos segundos.`);
      }),
    pause: (r: Runner, paused: boolean) =>
      void change(async () => {
        put(await ok(api[':id{[0-9]+}'].pause.$post({ param: param(r), json: { paused } })));
        shell.toast(paused ? `${r.name} queda en pausa.` : `${r.name} sale de la pausa.`);
      }),
    code: (r: Runner) =>
      void change(async () => {
        const next = await ok(api[':id{[0-9]+}'].code.$post({ param: param(r) }));
        put(next);
        setAdding(false);
        setAdded(next.added);
      }),
    remove: (r: Runner) =>
      void change(async () => {
        put(await ok(api[':id{[0-9]+}'].remove.$post({ param: param(r) })));
        if (added?.id === r.id) setAdded(null);
        shell.toast(`${r.name} ya no es un runner de este workspace.`);
      }),
  };

  return (
    <>
      <p className="lead">
        Máquinas para correr los trabajos de este workspace.{' '}
        {data.takesRuns
          ? 'Implementan issues, revisan y arreglan cambios, y hacen el inventario de una exploración. Con cada corrida viajan sus credenciales, que quien controla la máquina puede ver.'
          : 'Por ahora se conectan y muestran su estado: todo corre todavía en el nodo central.'}
        {data.version ? ` La versión del nodo central es la ${data.version}.` : ''}
      </p>
      <Sec title="Runners">
        {data.runners.map((r) => (
          <RunnerRow key={r.id} r={r} central={data.version} actions={actions} />
        ))}
        {added ? (
          <Join url={data.url} code={added.code} version={data.version} runner={data.runners.find((r) => r.id === added.id)} onClose={() => setAdded(null)} />
        ) : adding ? (
          <AddRunner onAdd={add} onCancel={() => setAdding(false)} />
        ) : (
          <div className="conn-add">
            <button className="btn-s primary" onClick={() => setAdding(true)}>
              Agregar un runner
            </button>
          </div>
        )}
      </Sec>
      {data.takesRuns ? <CentralNode use={data.central} alone={!data.runners.some((r) => r.state !== 'waiting')} onChange={useCentral} /> : null}
    </>
  );
}
