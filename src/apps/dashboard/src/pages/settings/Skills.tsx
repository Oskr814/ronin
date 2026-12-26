import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { SkillTag } from '@apps/dashboard/src/lib/icons.js';
import { ago, useNow } from '@ui/time.js';
import { Sec } from './parts.js';

// Ajustes → Workspaces → <workspace> → Skills (#739): what each of ronin's
// skills does and which tasks use it, its text, and the instructions this
// workspace adds to it, with every version. The skill is read-only: it
// comes with ronin; the instructions are the workspace's and go after it.

type View = Awaited<ReturnType<typeof load>>;
type Version = View['all']['versions'][number];

const load = (slug: string) => ok(client.api.settings.workspaces[':slug'].skills.$get({ param: { slug } }));
const key = (slug: string) => ['settings', 'skills', slug];

export function WorkspaceSkills({ slug }: { slug: string }) {
  const query = useQuery({ queryKey: key(slug), queryFn: () => load(slug) });
  if (query.error) return <p className="bad">{(query.error as Error).message}</p>;
  if (!query.data) return <div className="empty">Cargando…</div>;
  const v = query.data;

  return (
    <>
      <p className="lead">
        Lo que se hace en cada tarea lo dice su skill, que viene con la instalación y se actualiza con cada versión. Aquí se ve qué hace cada una y se le pueden
        sumar indicaciones de este workspace: van al final de la skill en cada corrida, y cada cambio queda como una versión nueva, que se puede volver a usar.
      </p>
      <Sec title="Para todas las corridas" lead="Lo que vale para cualquier tarea en los repositorios de este workspace.">
        <Instructions slug={slug} skill="*" label="todas las corridas" versions={v.all.versions} />
      </Sec>
      {v.flows.map((f) => (
        <Sec key={f.flow} title={f.flow}>
          {f.skills.map((s) => (
            <details key={s.name} className="aj-skill" data-ajskill={s.name}>
              <summary>
                <SkillTag name={s.name} />
                {s.versions[0]?.text ? <span className="aj-chip">con indicaciones</span> : null}
                <small>{s.description}</small>
              </summary>
              {s.tasks.length ? <p className="m">La usan: {s.tasks.join(', ')}.</p> : null}
              <details className="aj-skill-text">
                <summary>El texto de la skill</summary>
                <pre>{s.body}</pre>
              </details>
              <Instructions slug={slug} skill={s.name} label={s.name} versions={s.versions} />
            </details>
          ))}
        </Sec>
      ))}
    </>
  );
}

function Instructions({ slug, skill, label, versions }: { slug: string; skill: string; label: string; versions: Version[] }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const now = useNow();
  const current = versions[0]?.text ?? '';
  const [text, setText] = useState(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (value: string) => {
    setSaving(true);
    setError(null);
    try {
      queryClient.setQueryData(key(slug), await ok(client.api.settings.workspaces[':slug'].skills.$post({ param: { slug }, json: { skill, text: value } })));
      setText(value);
      shell.toast(value.trim() ? `Guardado: las corridas con ${label} lo siguen desde ahora.` : `Sin indicaciones para ${label}.`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return shell.unauthorized(e.message);
      setError(`No se pudo guardar: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="aj-skill-ins">
      <label className="field">
        <span>Indicaciones de este workspace para {label}</span>
        <textarea
          rows={4}
          maxLength={8000}
          value={text}
          disabled={saving}
          aria-label={`Indicaciones para ${label}`}
          placeholder="Por ejemplo: en los pedidos de reportes, ofrece siempre exportarlos a Excel."
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="acts">
        <button className="btn-s primary" disabled={saving || text.trim() === current.trim()} onClick={() => void save(text)}>
          {saving ? 'Guardando…' : 'Guardar'}
        </button>
      </div>
      {error && <p className="bad">{error}</p>}
      {versions.length ? (
        <details className="aj-skill-hist">
          <summary>
            {versions.length === 1 ? 'Una versión' : `${versions.length} versiones`} · la última de {versions[0].by}, {ago(versions[0].at, now)}
          </summary>
          <ul>
            {versions.map((x, i) => (
              <li key={x.version}>
                <b>Versión {x.version}</b> · {x.by} · {ago(x.at, now)}
                {x.text ? <pre>{x.text}</pre> : <span className="m"> · sin indicaciones</span>}
                {i > 0 ? (
                  <button className="btn-s" disabled={saving} onClick={() => void save(x.text)}>
                    Volver a esta versión
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
