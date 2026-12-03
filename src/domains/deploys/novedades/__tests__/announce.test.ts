import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rm } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const sendMail = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: (...args: unknown[]) => sendMail(...args) }));

const { announceUpdate, WAIT_FOR_ENTRY_MS, WAIT_FOR_RETRY_MS } = await import('../announce.js');
const { saveUpdate } = await import('../store.js');
const { addDeploy, listDeploys } = await import('@domains/deploys/store.js');
const { createUser, issueLink, redeemLink, setMailPrefs, updateUser } = await import('@domains/access/accounts.js');
const { createRequest, getRequest, updateRequest } = await import('@domains/portal/requests.js');
import type { DeployRecord } from '@domains/deploys/types.js';
import type { PortalGrant } from '@domains/access/types.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The portal, the meetings, the deploys and the sessions are in the database (#831).
const db = useTestDb(['portal_requests', 'portal_users', 'deploys', 'portal_updates', 'quotas', 'repo_state', 'locks', 'lock_waits', 'runs']);

const entry: RepoEntry = {
  productRepo: 'acme/app',
  productRepoPath: '/nope',
  deploy: {},
  portal: { name: 'Acme', apps: { backoffice: { name: 'Backoffice' }, tienda: { name: 'Tienda' } } },
};
const ENDED = '2026-10-25T12:00:00.000Z';
const LATER = Date.parse(ENDED) + WAIT_FOR_ENTRY_MS + 1;
const record = (over: Partial<DeployRecord> = {}): DeployRecord => ({
  repo: 'acme/app',
  tag: 'v1.0.1',
  prerelease: false,
  mode: 'all',
  base: 'v1.0.0',
  sha: 'abc',
  url: '',
  changes: [{ pr: 3, subject: 'feat (#3)' }],
  pedidos: [],
  by: 'persona',
  at: ENDED,
  endedAt: ENDED,
  state: 'deployed',
  ...over,
});
const announce = async (now: number) => withActiveRepo(entry, async () => announceUpdate((await listDeploys('acme/app'))[0], now));
const sentTo = () => sendMail.mock.calls.map((c) => (c[0] as { to: string }).to).sort();
const subjectOf = (to: string) => sendMail.mock.calls.find((c) => (c[0] as { to: string }).to === to)![0] as { subject: string; text: string };

async function person(email: string, grants: PortalGrant[]) {
  const user = await createUser({ email, name: 'Ana Pérez', grants, createdBy: 'oskr814' });
  await redeemLink((await issueLink(user.id, 'invite')).token, 'hash');
  return user;
}
const ready = (items: Array<{ app: string; pr: number | null }>) =>
  saveUpdate({
    repo: 'acme/app',
    tag: 'v1.0.1',
    state: 'ready',
    attempts: 1,
    title: 'Filtrar los pedidos por cliente',
    description: 'Filtros nuevos.',
    items: items.map((i) => ({ ...i, title: 't', text: 'x' })),
    prIssues: {},
    createdAt: ENDED,
  });

beforeEach(async () => {
  vi.clearAllMocks();
  await rm(config.portal.dataDir, { recursive: true, force: true });
});

describe('announcing an update that is live (#462)', () => {
  it('to everyone who can see an app it brought something to, the same email, once', async () => {
    await person('back@example.com', [{ repo: 'acme/app', app: 'backoffice' }]);
    await person('ambas@example.com', [
      { repo: 'acme/app', app: 'backoffice' },
      { repo: 'acme/app', app: 'tienda' },
    ]);
    await person('tienda@example.com', [{ repo: 'acme/app', app: 'tienda' }]);
    await person('otra@example.com', [{ repo: 'otro/repo', app: 'backoffice' }]);
    const off = await person('apagado@example.com', [{ repo: 'acme/app', app: 'backoffice' }]);
    await setMailPrefs(off.id, { deployed: false });
    const gone = await person('baja@example.com', [{ repo: 'acme/app', app: 'backoffice' }]);
    await updateUser(gone.id, { disabled: true });
    await addDeploy(record());
    await ready([{ app: 'backoffice', pr: 3 }]);
    await announce(Date.parse(ENDED));
    expect(sentTo()).toEqual(['ambas@example.com', 'back@example.com']);
    expect(subjectOf('ambas@example.com')).toMatchObject({
      subject: 'Nueva actualización: Filtrar los pedidos por cliente',
      text: expect.stringContaining('Filtros nuevos.'),
    });
    expect(subjectOf('back@example.com').text).toContain('/novedades/acme/app/v1.0.1');
    expect((await listDeploys())[0].notifiedAt).toBeDefined();
    await announce(Date.parse(ENDED));
    expect(sendMail).toHaveBeenCalledTimes(2);
  });

  it('waits for its entry a while, then goes with the requests it carried; in each, whether its person got it', async () => {
    const ana = await person('ana@example.com', [{ repo: 'acme/app', app: 'tienda' }]);
    const r = await createRequest({ userId: ana.id, repo: 'acme/app', app: 'tienda', text: 'El total más visible', images: [] });
    await updateRequest(r.number, (x) => {
      x.deployed = { tag: 'v1.0.1', at: ENDED };
    });
    await addDeploy(record());
    await announce(Date.parse(ENDED) + 60_000);
    expect(sendMail).not.toHaveBeenCalled();
    await announce(LATER);
    expect(sentTo()).toEqual(['ana@example.com']);
    expect(subjectOf('ana@example.com').text).toContain(`Trae: "${r.title}".`);
    expect((await getRequest(r.number))!.events?.filter((e) => e.kind === 'mail')).toEqual([
      expect.objectContaining({ to: 'person', subject: 'Nueva actualización de Tienda', ok: true }),
    ]);
  });

  it('waits for the second try of an entry that failed, then goes without it', async () => {
    await person('back@example.com', [{ repo: 'acme/app', app: 'backoffice' }]);
    await addDeploy(record());
    await saveUpdate({ repo: 'acme/app', tag: 'v1.0.1', state: 'failed', attempts: 1, items: [], prIssues: {}, createdAt: ENDED, error: 'sin JSON' });
    await announce(LATER);
    expect((await listDeploys())[0].notifiedAt).toBeUndefined();
    await ready([{ app: 'backoffice', pr: 3 }]);
    await announce(LATER);
    expect(sentTo()).toEqual(['back@example.com']);
    await db().deleteFrom('deploys').execute();
    await addDeploy(record());
    await saveUpdate({ repo: 'acme/app', tag: 'v1.0.1', state: 'failed', attempts: 1, items: [], prIssues: {}, createdAt: ENDED });
    await announce(Date.parse(ENDED) + WAIT_FOR_RETRY_MS + 1);
    expect((await listDeploys())[0].notifiedAt).toBeDefined();
  });

  it('tells nobody when it brought nothing anyone will notice, nor for a pre-release or one not live', async () => {
    await person('back@example.com', [{ repo: 'acme/app', app: 'backoffice' }]);
    await addDeploy(record());
    await ready([]);
    await announce(LATER);
    expect(sendMail).not.toHaveBeenCalled();
    expect((await listDeploys())[0].notifiedAt).toBeDefined();
    await db().deleteFrom('deploys').execute();
    for (const over of [{ prerelease: true }, { state: 'running' as const }]) {
      await db().deleteFrom('deploys').execute();
      await addDeploy(record(over));
      await ready([{ app: 'backoffice', pr: 3 }]);
      await announce(LATER);
    }
    expect(sendMail).not.toHaveBeenCalled();
  });
});
