import type { Reading } from '@platform/agents/workshop.js';

// The session the editing agent goes on with, when the first change brings
// it back up able to edit. The reading's own, only once it had a turn:
// Codex keeps a thread on disk from its first turn on, and a thread just
// started can't be resumed ("no rollout found for thread id"). Before
// that, whatever the reading started from: the workshop's session, or none.
export function editResume(
  live: { sessionId: string | null; answered: boolean },
  reading: Pick<Reading, 'resume' | 'fork'>,
): { resume: string; fork: boolean } | null {
  if (live.answered && live.sessionId) return { resume: live.sessionId, fork: false };

  return reading.resume ? { resume: reading.resume, fork: reading.fork } : null;
}
