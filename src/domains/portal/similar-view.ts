import { getUser } from '@domains/access/accounts.js';
import { advancesOf, type Advance } from './advance.js';
import { getRequest } from './requests.js';
import { otherView, personView, type SimilarView } from './person-view.js';
import { readableIn } from './similar.js';
import type { PortalApp, PortalDeps, PortalRequest } from './types.js';

// A request as whoever opens it sees it (#1467), with how far it is and the ones its messages
// name as they are now: one they can't open anymore isn't there.

const nameOf = async (userId: string): Promise<string> => (await getUser(userId))?.name ?? 'otra persona';
const firstName = (name: string) => name.split(/\s+/)[0] || name;

async function similarIn(r: PortalRequest, reader: string, apps: PortalApp[]): Promise<SimilarView[]> {
  const numbers = [...new Set(r.messages.flatMap((m) => (m.similar ?? []).map((s) => s.number)))];
  const found = await Promise.all(numbers.map((n) => getRequest(n)));

  const readable = found.filter((s): s is PortalRequest => s !== undefined && readableIn(apps, s));
  const advances = await advancesOf(readable);

  return Promise.all(
    readable.map(async (s) => ({
      number: s.number,
      title: s.title,
      by: s.userId === reader ? null : firstName(await nameOf(s.userId)),
      status: s.status,
      advance: advances.get(s.number) ?? null,
      createdAt: s.createdAt,
    })),
  );
}

export async function viewFor(r: PortalRequest, reader: string, apps: PortalApp[], deps: Pick<PortalDeps, 'doing' | 'inDashboard'>) {
  const app = apps.find((a) => a.repo === r.repo && a.app === r.app);
  // The portal shows neither (#1467).
  const [similar, advances] = deps.inDashboard ? await Promise.all([similarIn(r, reader, apps), advancesOf([r])]) : [[], new Map<number, Advance>()];
  const seen = { similar, advance: advances.get(r.number) ?? null };

  return r.userId === reader
    ? personView(r, app, { ...seen, doing: deps.doing?.(r.number) })
    : otherView(r, app, { id: reader, asker: firstName(await nameOf(r.userId)) }, seen);
}
