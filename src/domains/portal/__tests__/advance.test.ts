import { beforeEach, describe, expect, it } from 'vitest';
import { recordRelease, settleRelease } from '@domains/model/releases.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { advancesOf } from '../advance.js';
import { withoutMail } from '../person-view.js';
import type { PortalRequest } from '../types.js';

const db = useTestDb(['tasks', 'changes', 'works', 'projects', 'workspaces', 'events', 'change_releases']);

const REPO = 'northwind/shoppingcart';
const STARTED = '2026-12-20T10:00:00.000Z';
const REVIEWED = '2026-12-21T10:00:00.000Z';
const CLOSED = '2026-12-22T10:00:00.000Z';

let workspace: string;
let project: string;

beforeEach(async () => {
  workspace = (await db().insertInto('workspaces').values({ slug: 'default', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow())
    .id;
  project = (await db().insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
});

async function work(
  state: 'new' | 'in_progress' | 'in_review' | 'done',
  tasks: Array<'pending' | 'merged' | 'discarded'> = [],
): Promise<PortalRequest['work']> {
  const { id } = await db()
    .insertInto('works')
    .values({ workspace_id: workspace, project_id: project, title: 'x', origin: 'assigned', state, options: '{}' })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (tasks.length)
    await db()
      .insertInto('tasks')
      .values(tasks.map((t, position) => ({ work_id: id, position, title: 'x', state: t })))
      .execute();

  return { id, key: 'ENG-1', url: '', ref: { connectionId: 'c1', kind: 'work', id: 'l-1' } };
}
const moved = (id: string, to: string, at: string) =>
  db()
    .insertInto('events')
    .values({ source: 'test', entity_type: 'work', entity_id: id, kind: 'work.state', payload: JSON.stringify({ to }), at })
    .execute();
const request = (number: number, over: Partial<PortalRequest>) => ({ number, repo: REPO, events: [], ...over }) as PortalRequest;
const closed = (number: number, over: Partial<PortalRequest> = {}) =>
  request(number, { status: 'done', pr: number, events: [{ kind: 'closed', status: 'done', at: CLOSED }], ...over });
const states = async (...requests: PortalRequest[]) => [...(await advancesOf(requests, db()))].map(([n, a]) => [n, a.state]);

async function deployed(at: string): Promise<void> {
  await recordRelease(db(), { repo: REPO, tag: `v-${at}`, prerelease: false, prs: [900], at });
  await settleRelease(db(), { repo: REPO, tag: `v-${at}`, state: 'deployed', endedAt: at });
}

describe('how far a request is with the team (#1467)', () => {
  it('a big one nobody took yet has none, and then it goes with its work', async () => {
    const found = await states(
      request(1, { status: 'big', work: await work('new') }),
      request(2, { status: 'big', work: await work('in_progress') }),
      request(3, { status: 'big', work: await work('in_review') }),
      request(4, { status: 'awaiting-dev' }),
      request(5, { status: 'approved' }),
    );

    expect(found).toEqual([
      [2, 'working'],
      [3, 'review'],
      [5, 'working'],
    ]);
  });

  it('counts its parts, without the discarded ones, and says since when', async () => {
    const parts = (await work('in_progress', ['merged', 'pending', 'pending', 'discarded']))!;
    await moved(parts.id, 'in_progress', STARTED);
    await moved(parts.id, 'in_review', REVIEWED);

    const found = await advancesOf([request(1, { status: 'big', work: parts })], db());

    expect(found.get(1)).toEqual({ state: 'working', parts: { done: 1, total: 3 }, startedAt: STARTED, reviewedAt: REVIEWED });
  });

  it('approved, it waits for the application until it is there', async () => {
    await deployed('2026-12-15T10:00:00.000Z');

    const found = await states(closed(1), closed(2, { deployed: { tag: 'v1', at: CLOSED } }), closed(3, { pr: undefined }));

    expect(found).toEqual([
      [1, 'merged'],
      [2, 'live'],
      [3, 'ended'],
    ]);
  });

  it('ends there when the deploys of its repo are not followed, or no longer are', async () => {
    const never = await states(closed(1));
    await deployed('2026-10-01T10:00:00.000Z');
    const before = await states(closed(1));

    expect([never, before]).toEqual([[[1, 'ended']], [[1, 'ended']]]);
  });
});

describe('the answers in the dashboard', () => {
  it('do not promise an email', () => {
    const said = [
      'Voy a armar un prototipo. Te aviso aquí y por correo cuando esté listo.',
      'Ya hice el cambio. Ahora una persona lo revisa; te aviso por correo cuando esté listo.',
      'Se lo envié al equipo. Te aviso por correo cuando esté resuelto.',
    ].map(withoutMail);

    expect(said).toEqual([
      'Voy a armar un prototipo. Te aviso aquí cuando esté listo.',
      'Ya hice el cambio. Ahora una persona lo revisa.',
      'Se lo envié al equipo.',
    ]);
  });
});
