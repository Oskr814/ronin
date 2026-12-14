import type { Repo, Repos } from '@apps/dashboard/src/pages/settings/model.js';
import { onCommit, Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import { options } from './options.js';

// The model and the effort of its agents, over the general ones.
export function Agents({ d, r, save }: { d: Repos; r: Repo; save: (body: Record<string, unknown>) => Promise<void> }) {
  return (
    <Sec title="Agentes en este repositorio" lead="Gana sobre lo general para todo lo que corre en este repositorio.">
      <Row
        label="Modelo"
        desc="Para una cuenta de Claude con límites más bajos."
        ctl={
          <select
            className="aj-in"
            data-ajagent="model"
            aria-label="Modelo"
            defaultValue={d.models.includes(r.agent.model) ? r.agent.model : ''}
            ref={onCommit((el) => void save({ agent: { model: el.value || null } }))}
          >
            <option value="">El general ({d.defaults.model})</option>
            {options(d.models)}
          </select>
        }
      />
      <Row
        label="Esfuerzo"
        ctl={
          <select
            className="aj-in"
            data-ajagent="effort"
            aria-label="Esfuerzo"
            defaultValue={d.efforts.includes(r.agent.effort) ? r.agent.effort : ''}
            ref={onCommit((el) => void save({ agent: { effort: el.value || null } }))}
          >
            <option value="">El general ({d.defaults.effort})</option>
            {options(d.efforts)}
          </select>
        }
      />
    </Sec>
  );
}
