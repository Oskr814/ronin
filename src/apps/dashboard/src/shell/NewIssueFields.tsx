import { LinearIcon } from '../lib/github.js';
import { dayMonth } from '../lib/format.js';
import { endDay } from './context/model.js';
import { cycleName } from './sidebar/Scope.js';
import { changed, linearRepos, trackerOfRepo, type NewIssue } from './state.js';

// What a new issue gets in the workspace's tracker, beside its title and
// description: with Linear (#101), the project and the cycle it goes in,
// both optional; where the tracker has types (JIRA's, #1022), its type,
// only when there's more than one to choose from.
export function TrackerFields({ n }: { n: NewIssue }) {
  const planning = linearRepos().find((l) => l.repo === n.repo)?.planning;
  const types = trackerOfRepo(n.repo)?.types ?? [];
  const cycleLabel = (c: { name?: string; number: number; current?: boolean; startsAt: string; endsAt: string }) =>
    `${cycleName(c)}${c.current ? ', el actual' : ''} (${dayMonth(c.startsAt)} – ${endDay(c.endsAt)})`;

  return (
    <>
      {planning ? (
        <div className="ni-linear">
          <label className="field">
            <span>
              <LinearIcon /> Proyecto
            </span>
            <select
              id="ni-project"
              value={n.projectId}
              onChange={(e) => {
                n.projectId = e.target.value;
                changed();
              }}
            >
              <option value="">Sin proyecto</option>
              {planning.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>
              <LinearIcon /> Ciclo
            </span>
            <select
              id="ni-cycle"
              value={n.cycleId}
              onChange={(e) => {
                n.cycleId = e.target.value;
                changed();
              }}
            >
              <option value="">Sin ciclo</option>
              {planning.cycles.map((c) => (
                <option key={c.id} value={c.id}>
                  {cycleLabel(c)}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      {types.length > 1 ? (
        <div className="ni-linear">
          <label className="field">
            <span>Tipo</span>
            <select
              id="ni-type"
              value={n.type}
              onChange={(e) => {
                n.type = e.target.value;
                changed();
              }}
            >
              {types.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
    </>
  );
}
