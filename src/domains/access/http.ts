import type { Access, WorkspaceScope } from './types.js';

// Who's asking the dashboard: whoever logged in with GitHub (apps/api/http/auth.ts)
// and the repos they see, already checked by the tailnet listener.
