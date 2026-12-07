import { sweepSessions } from '@platform/agents/conversation/session.js';
import { log } from '@platform/logger.js';
import { getMeeting } from './meetings.js';

// The agent's session that reads a meeting (#841), kept between its readings: meeting-R-<n>.agent.
export const SESSION_KIND = 'meeting-R';

// The tick's: once nothing of it can be adjusted any more (created or set
// aside), a meeting's session goes, and one of a meeting that's gone.
export async function sweepMeetingSessions(): Promise<void> {
  const swept = await sweepSessions(SESSION_KIND, async (n) => {
    const meeting = await getMeeting(n);

    return !meeting || meeting.status === 'done' || meeting.status === 'discarded';
  });
  for (const n of swept) log.info(`reuniones: se borró la sesión del agente de R-${n}, que terminó`);
}
