import { useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { typeName } from '@apps/dashboard/src/lib/runs.js';
import { AGENT_NAME, LEVEL_NAME, LEVELS, levelModelText, modelOfLevel, type Level } from '@apps/dashboard/src/lib/levels.js';
import { Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import type { ModelsPage, TaskLevel } from '@apps/dashboard/src/pages/settings/model.js';

// The tasks of a workspace that run with another level when an agent runs
// them (#1137): its own, and ronin's («de ronin»), which it can change or
// take away. Each is of one agent: the same task with Claude and with Codex
// are two.

type Draft = { task: string; integration: string; level: Level };

const keyOf = (e: { task: string; integration: string }) => `${e.task}|${e.integration}`;

export function Exceptions({ page, put }: { page: ModelsPage; put: (next: unknown) => void }) {
  const shell = useShell();
  const change = useChange();
  const [query, setQuery] = useState('');
  // The one being added, or the key of the one being edited and its draft.
  const [adding, setAdding] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<{ key: string; draft: Draft } | null>(null);
  const integrations = [...new Set(page.agents.map((a) => a.integration))];
  const byDefault = (page.agents.find((a) => a.default) ?? page.agents[0])?.integration ?? 'claude';
  const modelOf = (d: Draft) => levelModelText(modelOfLevel(page.agents.find((a) => a.integration === d.integration)?.levels, d.level));

  const post = (json: { task: string; integration: string; level: Level | null }) =>
    ok(client.api.settings.workspaces[':slug'].models.task.$post({ param: { slug: page.slug }, json }));
  const save = (draft: Draft, before?: TaskLevel) =>
    change(async () => {
      let next = await post(draft);
      // To another agent: the one it was with goes.
      if (before && before.integration !== draft.integration) next = await post({ task: before.task, integration: before.integration, level: null });
      put(next);
      setAdding(null);
      setEditing(null);
      shell.toast(`Guardado: ${typeName(draft.task)} con ${AGENT_NAME[draft.integration]} corre con ${LEVEL_NAME[draft.level]}.`);
    });
  const remove = (e: TaskLevel) =>
    change(async () => {
      put(await post({ task: e.task, integration: e.integration, level: null }));
      shell.toast(`Guardado: ${typeName(e.task)} con ${AGENT_NAME[e.integration]} corre con el nivel del workspace.`);
    });

  const found = query.trim().toLowerCase();
  const results = found ? page.tasks.filter((t) => t.includes(found) || typeName(t).toLowerCase().includes(found)).slice(0, 6) : [];

  const form = (draft: Draft, set: (d: Draft) => void, onSave: () => void, onCancel: () => void, saveLabel: string, clash?: boolean) => (
    <div className="lvx-form">
      {integrations.length > 1 ? (
        <span className="seg" role="group" aria-label="Agente">
          {integrations.map((i) => (
            <button key={i} aria-pressed={draft.integration === i} onClick={() => set({ ...draft, integration: i })}>
              {AGENT_NAME[i] ?? i}
            </button>
          ))}
        </span>
      ) : null}
      <select className="aj-in" aria-label="Nivel" value={draft.level} onChange={(event) => set({ ...draft, level: event.target.value as Level })}>
        {LEVELS.map((l) => (
          <option key={l} value={l}>
            {LEVEL_NAME[l]}
          </option>
        ))}
      </select>
      <span className="mono lvx-model">{modelOf(draft)}</span>
      <span className="lvx-acts">
        <button className="btn-s primary" onClick={onSave}>
          {saveLabel}
        </button>
        <button className="btn-s" onClick={onCancel}>
          Cancelar
        </button>
      </span>
      {clash ? (
        <small className="lvx-clash">
          {typeName(draft.task)} ya tiene una excepción con {AGENT_NAME[draft.integration]}: al guardar, esta la reemplaza.
        </small>
      ) : null}
    </div>
  );

  return (
    <Sec title="Excepciones" lead="Tareas que corren con otro nivel cuando las corre un agente.">
      <div className="aj-row lvx-search">
        <input
          className="aj-in"
          type="search"
          aria-label="Buscar en el catálogo de tareas"
          placeholder="Buscar en el catálogo de tareas"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {results.length && !adding ? (
          <ul className="lvx-results">
            {results.map((t) => (
              <li key={t}>
                <span>
                  {typeName(t)} <small className="mono">{t}</small>
                </span>
                <button
                  className="btn-s"
                  onClick={() => {
                    setQuery('');
                    setAdding({ task: t, integration: byDefault, level: 'advanced' });
                  }}
                >
                  Elegir
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {adding ? (
          <div className="lvx-adding">
            <b>{typeName(adding.task)}</b>
            {form(
              adding,
              setAdding,
              () => void save(adding),
              () => setAdding(null),
              'Agregar',
              page.exceptions.some((x) => !x.ronin && keyOf(x) === keyOf(adding)),
            )}
          </div>
        ) : null}
      </div>
      {page.exceptions.map((e) => {
        const key = keyOf(e);
        if (editing?.key === key) {
          const draft = editing.draft;
          const clash = draft.integration !== e.integration && page.exceptions.some((x) => keyOf(x) === keyOf(draft));
          return (
            <div key={key} className="aj-row lvx-row editing">
              <b>{typeName(e.task)}</b>
              {form(
                draft,
                (d) => setEditing({ key, draft: d }),
                () => void save(draft, e),
                () => setEditing(null),
                'Guardar',
                clash,
              )}
            </div>
          );
        }
        return (
          <div key={key} className="aj-row lvx-row" data-ajexception={key}>
            <div className="l">
              <b>
                {typeName(e.task)} {e.ronin ? <span className="chip">de fábrica</span> : null}
              </b>
              <small className="mono">{e.task}</small>
            </div>
            <div className="ctl lvx-ctl">
              <span className="lvx-now">
                {AGENT_NAME[e.integration] ?? e.integration} · {LEVEL_NAME[e.level]}
                <small className="mono">{modelOf(e)}</small>
              </span>
              <button className="btn-s" onClick={() => setEditing({ key, draft: { task: e.task, integration: e.integration, level: e.level } })}>
                Editar
              </button>
              <button className="btn-s" onClick={() => void remove(e)}>
                Quitar
              </button>
            </div>
          </div>
        );
      })}
    </Sec>
  );
}
