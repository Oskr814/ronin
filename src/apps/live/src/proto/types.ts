import type { Pick } from '../frame.js';

// What the chat reads from a spec's prototype (#931): its view and its requests.

export type { Pick };

export interface Request {
  n: number;
  text: string;
  pick: Pick | null;
  // queued: a prototype makes one change at a time.
  status: 'queued' | 'working' | 'done' | 'failed';
  steps: string[];
  reply: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface View {
  id: string;
  role: 'owner' | 'viewer';
  status: 'open' | 'closed';
  // The spec ended: the prototype stays as it is.
  ended: { outcome: string; message?: string } | null;
  working: { n: number; startedAt: string } | null;
  requests: Request[];
  proto: { n: number; issue: string; version: number };
}
