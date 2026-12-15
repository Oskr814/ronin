import { describe, expect, it } from 'vitest';
import { editResume } from '../resume.js';

describe('editResume', () => {
  it('goes on with the reading once it answered', () => {
    const live = { sessionId: 'thread-1', answered: true };

    const resume = editResume(live, { resume: 'workshop-1', fork: true });

    expect(resume).toEqual({ resume: 'thread-1', fork: false });
  });

  it('starts anew when the reading never had a turn and the workshop has no session: its thread is not on disk yet', () => {
    const live = { sessionId: 'thread-1', answered: false };

    const resume = editResume(live, { resume: null, fork: false });

    expect(resume).toBeNull();
  });

  it('starts from the workshop session when the reading never had a turn', () => {
    const live = { sessionId: 'thread-fork', answered: false };

    const resume = editResume(live, { resume: 'workshop-1', fork: true });

    expect(resume).toEqual({ resume: 'workshop-1', fork: true });
  });
});
