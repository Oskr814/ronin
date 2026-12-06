import { sweepSessions } from '@platform/agents/conversation/session.js';
import { log } from '@platform/logger.js';
import { getRequest } from './requests.js';
import { ENDED } from './requests-rules.js';

// The agent's session that reads a request (#841), kept between its reads: portal-P-<n>.agent.
export const SESSION_KIND = 'portal-P';

// The tick's: an ended request's session goes, and one of a request that's gone.
export async function sweepPortalSessions(): Promise<void> {
  const swept = await sweepSessions(SESSION_KIND, async (n) => {
    const request = await getRequest(n);

    return !request || ENDED.includes(request.status);
  });
  for (const n of swept) log.info(`portal: se borró la sesión del agente del pedido P-${n}, que terminó`);
}
