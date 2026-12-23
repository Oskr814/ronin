// Where a tracker's works stand in its planning (#101, #1294): their
// project and cycle, and the current cycle with its works. What Hoy, the
// sidebar and the tick's order read, by the issues contract.

export type PlannedStateType = 'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled' | 'duplicate';

export interface PlannedWork {
  // The key people use (ENG-214), the work's own in the model.
  id: string;
  title: string;
  url: string;
  state: { name: string; type: PlannedStateType };
  project?: { id: string; name: string };
  assignee?: string;
  cycle?: { number: number; name?: string; current: boolean };
}

export interface TrackerCycle {
  // The key of the team it's of (ENG).
  team: string;
  number: number;
  name?: string;
  startsAt: string;
  endsAt: string;
  // Its works and how many were done, one value per day since it started.
  scopeHistory: number[];
  doneHistory: number[];
  works: PlannedWork[];
}
