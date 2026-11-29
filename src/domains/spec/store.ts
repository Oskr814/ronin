// A spec's conversation (#772), as the dashboard and its own process read
// it. The API writes the team's messages and wakes the process; the process
// (daemon.ts) answers them, one turn at a time, and writes ronin's.

export * from './store-types.js';
// changed() stays out: it's what the sessions and the messages share.
export {
  claimStart,
  createSession,
  getSession,
  lastSessionOf,
  openSessionOf,
  openSessions,
  requestPr,
  sessionsWithPr,
  specViews,
  SpecTaken,
  updateSession,
  type NewSession,
  type SessionPatch,
} from './store-sessions.js';
export * from './store-messages.js';
