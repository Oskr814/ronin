import { sweepSessions } from '@platform/agents/conversation/session.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { presentedSince } from './store.js';

// The agent's session that presented a PR (#841), kept for the questions
// about it: present-pr-<n>.agent, next to the presentation's checkout.
export const SESSION_KIND = 'present-pr';

// How long a PR's session stays after its last presentation was asked for.
export const SESSION_DAYS = 14;

// The tick's: a session goes once its PR wasn't presented for SESSION_DAYS.
export async function sweepPresentationSessions(now = new Date()): Promise<void> {
  const since = new Date(now.getTime() - SESSION_DAYS * 24 * 60 * 60 * 1000);
  const recent = new Map<string, Set<number>>();
  const swept = await sweepSessions(SESSION_KIND, async (n, repo) => {
    if (!recent.has(repo)) recent.set(repo, await presentedSince(getDb(), repo, since));

    return !recent.get(repo)!.has(n);
  });
  for (const n of swept) log.info(`presentación: se borró la sesión del agente del pull request #${n}`);
}
