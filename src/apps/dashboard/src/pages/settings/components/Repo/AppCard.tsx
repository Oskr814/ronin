import type { Words } from '@apps/dashboard/src/lib/words.js';
import type { Repo, RepoApp } from '@apps/dashboard/src/pages/settings/model.js';
import { onCommit, Row, Switch } from '@apps/dashboard/src/pages/settings/parts.js';
import { options } from './options.js';

// One application of the repo's ronin.app.json, on its card.
export function AppCard({ a, r, w, save }: { a: RepoApp; r: Repo; w: Words; save: (body: Record<string, unknown>) => Promise<void> }) {
  const projects = r.linear?.projects ?? [];
  const lastInPortal = a.portal && r.apps.filter((x) => x.portal).length === 1;
  const toggle = (key: 'portal' | 'explore' | 'nightly' | 'knowledgePortal' | 'knowledgePreviews', on: boolean) => save({ app: { id: a.id, [key]: !on } });
  const text = (key: 'name' | 'description' | 'project') =>
    onCommit<HTMLInputElement | HTMLSelectElement>((el) => void save({ app: { id: a.id, [key]: el.value || (key === 'project' ? null : el.value) } }));

  return (
    <div className="aj-card aj-appcard">
      <div className="aj-apphead">
        <b className="mono">{a.id}</b>
        {a.inManifest ? null : <small className="warn-t">ya no está en ronin.app.json</small>}
      </div>
      <Row
        label="En el portal"
        desc={lastInPortal ? 'Es la única aplicación del portal en este repositorio: el portal necesita al menos una.' : 'Quien pide ajustes puede elegirla.'}
        ctl={
          <Switch
            on={a.portal}
            data-ajapp={a.id}
            data-f="portal"
            label={`${a.id} en el portal`}
            disabled={lastInPortal || (!a.inManifest && !a.portal)}
            onToggle={() => void toggle('portal', a.portal)}
          />
        }
      />
      {a.portal ? (
        <>
          <Row
            label="Nombre en el portal"
            desc="Con el que la ve quien pide."
            ctl={
              <input
                className="aj-in"
                maxLength={80}
                data-ajapp={a.id}
                data-f="name"
                defaultValue={a.name ?? ''}
                aria-label={`Nombre de ${a.id} en el portal`}
                ref={text('name')}
              />
            }
          />
          <Row
            label="Descripción"
            desc="Una línea debajo del nombre, para saber cuál elegir."
            ctl={
              <input
                className="aj-in aj-wide"
                maxLength={200}
                data-ajapp={a.id}
                data-f="description"
                defaultValue={a.description ?? ''}
                placeholder="Opcional"
                aria-label={`Descripción de ${a.id}`}
                ref={text('description')}
              />
            }
          />
          <Row
            sub
            label="Bitácora"
            desc="Los agentes de sus pedidos leen y completan lo que aprendieron de la aplicación en pedidos anteriores."
            ctl={
              <Switch
                on={a.knowledgePortal}
                data-ajapp={a.id}
                data-f="knowledgePortal"
                label={`Bitácora de ${a.id} en el portal`}
                onToggle={() => void toggle('knowledgePortal', a.knowledgePortal)}
              />
            }
          />
        </>
      ) : null}
      <Row
        label="Bitácora en las previews"
        desc="Los agentes que preparan los datos de una preview leen y completan la bitácora de la aplicación."
        ctl={
          <Switch
            on={a.knowledgePreviews}
            data-ajapp={a.id}
            data-f="knowledgePreviews"
            label={`Bitácora de ${a.id} en las previews`}
            onToggle={() => void toggle('knowledgePreviews', a.knowledgePreviews)}
          />
        }
      />
      <Row
        label="Exploración"
        desc={`Un agente la usa como un QA y propone mejoras en ${w.change.the} de exploración. Aparece en Exploraciones, con «Explorar ahora».`}
        ctl={<Switch on={a.explore} data-ajapp={a.id} data-f="explore" label={`Explorar ${a.id}`} onToggle={() => void toggle('explore', a.explore)} />}
      />
      {a.explore ? (
        <Row
          sub
          label="De noche"
          desc="Cada noche, en la ventana de Ajustes → Exploración. Apagada: solo a mano, y la aplicación sigue en Exploraciones."
          ctl={
            <Switch on={a.nightly} data-ajapp={a.id} data-f="nightly" label={`Explorar ${a.id} de noche`} onToggle={() => void toggle('nightly', a.nightly)} />
          }
        />
      ) : null}
      {r.linear ? (
        <Row
          label="Proyecto de Linear"
          desc="Donde van los issues que abre su exploración."
          ctl={
            <select
              className="aj-in"
              data-ajapp={a.id}
              data-f="project"
              aria-label={`Proyecto de Linear de ${a.id}`}
              defaultValue={a.project ?? ''}
              ref={text('project')}
            >
              <option value="">Sin proyecto</option>
              {options([...new Set([...(a.project ? [a.project] : []), ...projects])])}
            </select>
          }
        />
      ) : null}
    </div>
  );
}
