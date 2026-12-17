// What changed in a conversation, on the bus: the page reads it again, and
// the processes of its sessions look for new messages.
export const CHAT_EVENT = 'chat';

// ronin's answer as it's written: what was added to message `n`.
export const CHAT_TEXT_EVENT = 'chat-text';

// To the process of one session (types.ts's ChatControl). It says neither a
// repo nor a login to send it to, so no page hears it (apps/api's events.ts).
export const CHAT_CONTROL = 'chat-control';

// The worker that starts a session's process (worker.ts), by its name for
// launchWorker, and the process: importing either would run it in the
// importer's.
export const CHAT_WORKER = 'domains/chat/worker';
export const CHAT_DAEMON = 'domains/chat/daemon';
