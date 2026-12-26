import { sees } from '@domains/access/access.js';
import { getUser } from '@domains/access/accounts.js';
import { interviewText } from '@domains/portal/interview.js';
import { getRequest, issueName, listRequests } from '@domains/portal/requests.js';
import type { PortalRequest } from '@domains/portal/types.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';

// What people asked for (#1467), read from the team's chat: whether there's
// a request for something already, and one with its conversation. Only of
// the repositories who wrote the message sees. Nothing here writes.

type Read = { result: Record<string, unknown> } | { why: string };

const MAX_REQUESTS = 150;
const MAX_ASKED = 200;
const MAX_CONVERSATION = 40_000;

// tone: keep, an answer to the agent.
export const REQUEST_NOT_SEEN = 'Ese pedido no existe, o quien te escribió no lo ve en ronin.';

const headOf = async (r: PortalRequest) => ({
  request: `P-${r.number}`,
  title: r.title,
  repo: r.repo,
  app: r.app,
  status: r.status,
  by: (await getUser(r.userId))?.name ?? null,
  createdAt: r.createdAt,
  link: `/pedidos/${r.number}`,
});

const askedIn = (r: PortalRequest) => (r.messages.find((m) => m.from === 'person')?.text ?? '').slice(0, MAX_ASKED);

function conversationOf(r: PortalRequest): string {
  const said = r.messages.map((m) => `${m.from === 'team' ? 'Equipo' : m.from === 'ronin' ? 'ronin' : 'Persona'}: ${interviewText(m)}`).join('\n\n');

  return said.length > MAX_CONVERSATION ? `[…principio recortado]\n${said.slice(-MAX_CONVERSATION)}` : said;
}

export async function readRequests(person: Person, ref?: string): Promise<Read> {
  if (ref === undefined) {
    const seen = (await listRequests()).filter((r) => sees(person.access, r.repo)).sort((a, b) => b.number - a.number);
    const requests = await Promise.all(seen.slice(0, MAX_REQUESTS).map(async (r) => ({ ...(await headOf(r)), asked: askedIn(r) })));

    return { result: { total: seen.length, requests } };
  }

  const r = await getRequest(Number(ref.slice(2)));
  if (!r || r.talk || r.withdrawn || !sees(person.access, r.repo)) return { why: REQUEST_NOT_SEEN };

  return {
    result: {
      ...(await headOf(r)),
      ...(r.verdict
        ? { verdict: { kind: r.verdict.kind, summary: r.verdict.summary, reason: r.verdict.reason ?? null, proposal: r.verdict.proposal ?? null } }
        : {}),
      issue: issueName(r),
      pr: r.pr ?? null,
      conversation: conversationOf(r),
    },
  };
}
