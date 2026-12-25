import type { CentralRuns } from '@platform/db/schema.js';
import type { MachineState } from '@platform/runners/protocol.js';

// 'waiting': added, its machine hasn't joined; 'lost': it stopped answering.
export type RunnerState = 'waiting' | 'connected' | 'lost';

export interface RunnerView {
  id: string;
  name: string;
  slots: number;
  state: RunnerState;
  // While it waits: until when its code works. Null once it ran out.
  codeUntil: string | null;
  lastSeenAt: string | null;
  machine: MachineState | null;
  paused: Array<'dashboard' | 'machine'>;
  // The runs it has now, by their name.
  running: string[];
}

export interface RunnersView {
  // The dashboard's address, which the machine connects to; null with one person, whose ronin only this machine reaches.
  url: string | null;
  // Whether they take runs (RONIN_REMOTE_RUNS).
  takesRuns: boolean;
  // How much the workspace uses the central node.
  central: CentralRuns;
  // The published version the central node runs; null, an image built on its machine.
  version: string | null;
  runners: Array<RunnerView & { behind: boolean }>;
}

// A code is shown once, when it's made.
export type RunnerAdded = RunnersView & { added: { id: string; code: string } };
