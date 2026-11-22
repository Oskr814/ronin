import { beforeEach, describe, expect, it } from 'vitest';
import type { IdentityRef } from '../contract/common.js';
import type { NotifyIntegration } from '../contract/notify.js';
import { expectActorConsistent, expectIntegrationError } from './common.js';

// The notify role's contract battery (#501, §10).

export interface NotifyWorld {
  // How many messages the person got.
  sentCount(to: IdentityRef): Promise<number>;
  // The API's next answer is its rate limit; returns the reset it announces.
  rateLimitNext(): Promise<Date>;
}

export interface NotifyHarness {
  integration: NotifyIntegration;
  world: NotifyWorld;
  person: IdentityRef;
}

export function describeNotifyContract(name: string, makeHarness: () => Promise<NotifyHarness>): void {
  describe(`contrato de avisos: ${name}`, () => {
    let h: NotifyHarness;
    let notify: NotifyIntegration;
    const message = { subject: 'Tu pedido está listo', text: 'Se puede ver en la preview.' };

    beforeEach(async () => {
      h = await makeHarness();
      notify = h.integration;
    });

    it('expone su actor, y distinctActor sale de su perfil', () => {
      expectActorConsistent(notify);
    });

    it('avisa una vez por clave', async () => {
      const first = await notify.send(h.person, message, 'k-1');

      const again = await notify.send(h.person, message, 'k-1');

      expect(first.connectionId).toBe(notify.connectionId);
      expect(again).toEqual(first);
      expect(await h.world.sentCount(h.person)).toBe(1);
    });

    it('con otra clave, es otro aviso', async () => {
      await notify.send(h.person, message, 'k-1');

      await notify.send(h.person, message, 'k-2');

      expect(await h.world.sentCount(h.person)).toBe(2);
    });

    it('manda acciones solo si las tiene', async () => {
      const withActions = { ...message, actions: [{ label: 'Aprobar', url: 'https://pedidos.example.com/p/1' }] };

      const sending = notify.send(h.person, withActions, 'k-1');

      if (notify.capabilities.actions) {
        await sending;
        expect(await h.world.sentCount(h.person)).toBe(1);
      } else {
        await expectIntegrationError(sending, 'unsupported');
        expect(await h.world.sentCount(h.person)).toBe(0);
      }
    });

    it('dice rate_limited con cuándo se reinicia, y se reintenta', async () => {
      const resetAt = await h.world.rateLimitNext();

      const error = await expectIntegrationError(notify.send(h.person, message, 'k-1'), 'rate_limited');

      expect(error.resetAt?.getTime()).toBe(resetAt.getTime());
      expect(await h.world.sentCount(h.person)).toBe(0);
      expect(await notify.send(h.person, message, 'k-1')).toBeTruthy();
    });
  });
}
