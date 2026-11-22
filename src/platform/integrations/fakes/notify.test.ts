import { describe, expect, it } from 'vitest';
import { IntegrationError } from '../contract/errors.js';
import { describeNotifyContract, type NotifyHarness } from '../contract-tests/notify.js';
import { FakeClock } from './common.js';
import { FakeNotify, type FakeNotifyOptions } from './notify.js';

// The notify contract against the fake, with and without quick actions.

const person = { id: 'persona@example.com' };

function harness(opts: FakeNotifyOptions = {}): () => Promise<NotifyHarness> {
  return async () => {
    const clock = new FakeClock();
    const fake = new FakeNotify({ clock, ...opts });

    return {
      integration: fake,
      person,
      world: {
        sentCount: async (to) => fake.world.sent(to).length,
        rateLimitNext: async () => {
          const resetAt = new Date(clock.now().getTime() + 60_000);
          fake.failures.failNext('*', new IntegrationError('rate_limited', 'límite de la API', { resetAt }));

          return resetAt;
        },
      },
    };
  };
}

describeNotifyContract('falsa, con acciones', harness());
describeNotifyContract('falsa, sin acciones', harness({ capabilities: { actions: false } }));

describe('FakeNotify', () => {
  it('guarda lo que mandó, a quién y cuándo', async () => {
    const clock = new FakeClock('2026-03-01T09:00:00Z');
    const notify = new FakeNotify({ clock });

    await notify.send(person, { subject: 'Hola', text: 'Listo' }, 'k-1');

    expect(notify.world.sent(person)).toEqual([
      expect.objectContaining({ to: person, message: { subject: 'Hola', text: 'Listo' }, at: new Date('2026-03-01T09:00:00Z') }),
    ]);
  });
});
