import type { Planning } from '@platform/integrations/contract/issues.js';
import type { PlannedStateType, PlannedWork, TrackerCycle } from '@platform/integrations/contract/planned.js';
import type { StoredWork } from './types.js';

// Where the fake tracker's works are planned (contract/planned.ts).

const TYPES: Record<string, PlannedStateType> = { Backlog: 'backlog', Todo: 'unstarted', Done: 'completed', Canceled: 'canceled', closed: 'completed' };

export function plannedOf(plan: Planning, work: StoredWork): PlannedWork {
  const project = plan.projects.find((p) => p.id === work.planned.projectId);
  const cycle = plan.cycles.find((c) => c.id === work.planned.cycleId);

  return {
    id: work.key,
    title: work.title,
    url: `https://tracker.example.com/${work.key}`,
    state: { name: work.stateName, type: TYPES[work.stateName] ?? 'started' },
    ...(project ? { project: { id: project.id, name: project.name } } : {}),
    ...(work.assignee ? { assignee: work.assignee.login } : {}),
    ...(cycle ? { cycle: { number: cycle.number, ...(cycle.name ? { name: cycle.name } : {}), current: cycle.current } } : {}),
  };
}

export function currentCycleOf(plan: Planning, stored: StoredWork[], team: string): TrackerCycle | null {
  const cycle = plan.cycles.find((c) => c.current);
  if (!cycle) return null;

  const works = stored
    .filter((w) => w.planned.cycleId === cycle.id)
    .map((w) => plannedOf(plan, w))
    .filter((w) => w.state.type !== 'canceled');

  return {
    team,
    number: cycle.number,
    ...(cycle.name ? { name: cycle.name } : {}),
    startsAt: cycle.startsAt,
    endsAt: cycle.endsAt,
    scopeHistory: [works.length],
    doneHistory: [works.filter((w) => w.state.type === 'completed').length],
    works,
  };
}
