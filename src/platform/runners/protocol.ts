import { z } from 'zod';

// What a runner on another machine and the central node say to each other
// (#1340). The machine always calls: it opens every connection, and never
// reaches the database.
//   POST /api/runners/join    { code, protocol, machine } → { secret, name, workspace }
//   POST /api/runners/beat    { protocol, machine } → RunnerOrders
//   POST /api/runners/pause   { paused } → RunnerOrders
// The last two with the machine's secret, as `Authorization: Bearer`.

// Goes up when an old runner and a new central node no longer understand each other.
export const PROTOCOL = 1;

export const BEAT_MS = 15_000;
// Without a beat for this long, it's disconnected.
export const LOST_MS = 50_000;

export const machineSchema = z.object({
  cores: z.number().int().min(1).max(4096),
  // From 0 to 1.
  cpu: z.number().min(0).max(1),
  memUsedBytes: z.number().min(0),
  memTotalBytes: z.number().min(0),
  diskFreeBytes: z.number().min(0),
});
export type MachineState = z.infer<typeof machineSchema>;

export const joinSchema = z.object({ code: z.string().max(100), protocol: z.number(), machine: machineSchema });
export const beatSchema = z.object({ protocol: z.number(), machine: machineSchema });
export const pauseSchema = z.object({ paused: z.boolean() });

export interface Joined {
  secret: string;
  name: string;
  workspace: string;
}

// What the central node wants of it now.
export interface RunnerOrders {
  name: string;
  workspace: string;
  slots: number;
  // Who paused it: 'dashboard', 'machine' or both.
  paused: Array<'dashboard' | 'machine'>;
}
