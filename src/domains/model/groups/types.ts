import type { ProjectBlocker } from '@platform/integrations/contract/projects.js';
import type { TrackedWorker } from '@platform/workers/tracked.js';

// Issues of a project delegated together (#1146), and what each one waits for.

export type GroupState = 'reading' | 'ready' | 'failed';
export type WaitSource = 'tracker' | 'read' | 'person';

// One of the project's issues, by its id in the tracker.
export interface GroupItem {
  externalId: string;
  key: string;
}

// `issue` doesn't start before `needs` is done.
export interface Wait {
  issue: string;
  needs: string;
  needsKey: string;
  why: string;
  source: WaitSource;
  // What the reading found against what the person said: the person's word stands.
  against?: string;
}

export interface WorkGroup {
  number: number;
  projectId: string;
  repo: string;
  by: string;
  said: string;
  state: GroupState;
  preview: boolean;
  error: string | null;
  worker?: TrackedWorker;
  updatedAt: string;
  items: GroupItem[];
  waits: Wait[];
}

export interface NewGroup {
  projectId: string;
  connectionId: string;
  repo: string;
  by: string;
  said: string;
  items: GroupItem[];
  // What the tracker says, whatever the reading finds.
  blockers: ProjectBlocker[];
  preview: boolean;
}

// What an issue still waits for, as its page shows it.
export interface OpenWait extends Wait {
  group: number;
  by: string;
}
