// The names a spec's session shares between its files: the worker, the
// event of the bus and who ronin is in the conversation.

// The worker that starts a session's process (worker.ts), by its name for
// launchWorker: importing worker.ts would run it in the importer's process.
export const SPEC_WORKER = 'domains/spec/worker';

// What the bus says when something of a session changed: the dashboard
// reads it again, and its process (when it's up) looks for new messages.
export const SPEC_EVENT = 'spec';

export const RONIN = 'ronin';
