// ronin's states, and which of the tracker's statuses shows each (#1022,
// contract/states.ts): a row of ids per state, its destination first.
export type WorkStateKey = 'new' | 'ready' | 'in_progress' | 'in_review' | 'done' | 'discarded';
export type StateMap = Partial<Record<WorkStateKey, string[]>>;
export interface TrackerStatus {
  id: string;
  name: string;
  category: 'new' | 'indeterminate' | 'done';
  // The issue types whose workflow has it (JIRA's).
  types?: string[];
}
export interface TrackerStates {
  statuses: TrackerStatus[];
  // What ronin does on its own; `map`, the one saved (null without one).
  suggested: StateMap;
  map: StateMap | null;
  readAt: string;
}
