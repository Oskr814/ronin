import { describe, expect, it } from 'vitest';
import type { IdentityRef } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import { describeIssuesContract } from '../contract-tests/issues.js';
import { describeIssuesPersonContract, type IssuesPersonHarness } from '../contract-tests/issues-person.js';
import { FakeClock } from './common.js';
import { FakeIssues, type FakeIssuesOptions } from './issues.js';

// The issues contract against the fake, as each kind of tracker it stands for.

const ana: IdentityRef = { id: 'u-ana', login: 'ana' };

function harness(opts: FakeIssuesOptions = {}): () => Promise<IssuesPersonHarness> {
  return async () => {
    const clock = new FakeClock();
    // Small pages, so the battery goes through hasMore.
    const fake = new FakeIssues({ clock, pageSize: 2, ...opts });

    return {
      integration: fake,
      person: ana,
      authors: {
        work: async (ref) => fake.world.createdBy(ref)?.id ?? null,
        comment: async (ref, comment) => fake.world.comments(ref).find((c) => c.ref.id === comment.id)?.author?.id ?? null,
      },
      missingRef: { connectionId: fake.connectionId, kind: 'work', id: '999' },
      project: { repo: 'northwind/shoppingcart' },
      world: {
        createWork: async (input) => fake.world.createWork(input),
        editWork: async (ref, patch) => fake.world.edit(ref, patch),
        assignToConnection: async (ref) => fake.world.assign(ref, fake.actor.identity),
        closeWork: async (ref) => fake.world.close(ref, 'completed'),
        commentCount: async (ref) => fake.world.comments(ref).length,
        commentAsPerson: async (ref, body) => {
          fake.world.comment(ref, body, ana);
          return 'ana';
        },
        tasks: async (ref) => fake.world.tasks(ref),
        subWorks: async (ref) => fake.world.subWorks(ref),
        propose: async (ref) => fake.world.propose(ref, ana),
        image: async (url) => fake.images.get(url) ?? null,
        planned: async (ref) => fake.world.planned(ref),
        // A status of the workflow's own, open, with no transition out.
        noTransition: async () => {
          const ref = fake.world.createWork({ title: 'Esperando a QA' });
          fake.world.move(ref, 'En QA');

          return { ref, state: 'in_progress' };
        },
        rateLimitNext: async () => {
          const resetAt = new Date(clock.now().getTime() + 60_000);
          fake.failures.failNext('*', new IntegrationError('rate_limited', 'límite de la API', { resetAt }));

          return resetAt;
        },
      },
    };
  };
}

describeIssuesContract(
  'falsa, como Linear',
  harness({
    images: true,
    capabilities: { planning: true },
    planning: {
      projects: [],
      cycles: [
        { id: 'c-7', number: 7, startsAt: '2026-11-10', endsAt: '2026-11-24', current: true },
        { id: 'c-8', number: 8, startsAt: '2026-11-24', endsAt: '2026-12-08', current: false },
      ],
      people: [{ id: 'u-ana', name: 'Ana' }],
    },
  }),
);
describeIssuesContract('falsa, como GitHub Issues', harness({ capabilities: { tasks: 'checklist', customStates: false } }));
describeIssuesContract('falsa, como JIRA', harness({ keyPrefix: 'APP', capabilities: { transitions: true, proposals: true } }));
describeIssuesContract('falsa, con el token del dev', harness({ actor: { profile: 'personal', identity: ana } }));
describeIssuesContract('falsa, sin escribir como una persona', harness({ capabilities: { personWrites: false } }));

describeIssuesPersonContract('falsa', harness());
describeIssuesPersonContract('falsa, como JIRA', harness({ keyPrefix: 'APP', capabilities: { transitions: true } }));
describeIssuesPersonContract('falsa, sin escribir como una persona', harness({ capabilities: { personWrites: false } }));

describe('FakeIssues', () => {
  it('falla solo la próxima llamada de la operación indicada', async () => {
    const fake = new FakeIssues();
    const ref = fake.world.createWork({ title: 'Uno' });
    fake.failures.failNext('comment', new IntegrationError('transient', 'se cortó'));

    const first = fake.comment(ref, 'Hola', 'k-1');

    await expect(first).rejects.toMatchObject({ code: 'transient' });
    await expect(fake.get(ref)).resolves.toMatchObject({ title: 'Uno' });
    await expect(fake.comment(ref, 'Hola', 'k-1')).resolves.toMatchObject({ kind: 'comment' });
  });

  it('fecha los cambios con su reloj', async () => {
    const clock = new FakeClock('2026-03-01T09:00:00Z');
    const fake = new FakeIssues({ clock });
    const ref = fake.world.createWork({ title: 'Uno' });
    clock.advance(60_000);

    fake.world.edit(ref, { title: 'Uno, editado' });

    expect((await fake.get(ref)).updatedAt.toISOString()).toBe('2026-03-01T09:01:00.000Z');
  });

  it('un estado movido a mano se ve, con su nombre', async () => {
    const fake = new FakeIssues();
    const ref = fake.world.createWork({ title: 'Uno' });

    fake.world.move(ref, 'Todo');

    expect(await fake.get(ref)).toMatchObject({ stateName: 'Todo', status: 'open' });
  });

  it('con transiciones, usa las que se le dan', async () => {
    const fake = new FakeIssues({ capabilities: { transitions: true }, transitions: { Backlog: ['Todo'], Todo: ['In Progress'] } });
    const ref = fake.world.createWork({ title: 'Uno' });

    const skipping = fake.reflectState(ref, { state: 'in_progress', blocked: false });

    await expect(skipping).rejects.toMatchObject({ code: 'no_transition' });
  });

  it('shows a block a person put or took off by hand', async () => {
    const fake = new FakeIssues();
    const ref = fake.world.createWork({ title: 'Uno' });

    fake.world.setBlocked(ref, true);
    const blocked = (await fake.get(ref)).blocked;
    fake.world.setBlocked(ref, false);

    expect(blocked).toBe(true);
    expect((await fake.get(ref)).blocked).toBe(false);
  });

  it('with transitions, shows a block without moving the state, so it needs none', async () => {
    const fake = new FakeIssues({ capabilities: { transitions: true }, transitions: { Backlog: [] } });
    const ref = fake.world.createWork({ title: 'Uno' });

    await fake.reflectState(ref, { state: 'new', blocked: true });

    expect(await fake.get(ref)).toMatchObject({ stateName: 'Backlog', blocked: true });
  });

  it('no encuentra una referencia de otra conexión', async () => {
    const fake = new FakeIssues({ connectionId: 'linear-a' });
    const ref = fake.world.createWork({ title: 'Uno' });

    const other = fake.get({ ...ref, connectionId: 'linear-b' });

    await expect(other).rejects.toMatchObject({ code: 'not_found' });
  });
});
