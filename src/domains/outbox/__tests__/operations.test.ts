import { describe, expect, it } from 'vitest';
import { FakeNotify } from '@platform/integrations/fakes/notify.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { OPERATIONS, isOperation, signature, withFooter } from '../operations.js';
import { BACKOFF_BASE_MS, BACKOFF_MAX_MS, backoffMs } from '../outbox.js';

// The outbox's operation table and the visible signature (#501, §5, §7),
// without a database.
describe('the outbox operations', () => {
  it('names who asked: their account when linked, their name if not, and only ronin without a person', () => {
    expect(signature({ login: 'ana', name: 'Ana' })).toBe('🤖 ronin, a pedido de @ana');
    expect(signature({ login: null, name: 'Beto' })).toBe('🤖 ronin, a pedido de Beto');
    expect(signature(null)).toBe('🤖 ronin');
  });

  it('signs a text once, however many times it goes out', () => {
    const footer = signature({ login: 'ana', name: 'Ana' });

    const once = withFooter('Listo el plan', footer);
    const twice = withFooter(once, footer);

    expect(once).toBe('Listo el plan\n\n---\n🤖 ronin, a pedido de @ana');
    expect(twice).toBe(once);
  });

  it('signs a change update only when it changes the body', () => {
    const ref = { connectionId: '1', kind: 'change', id: 'contoso/contoso#3' };
    const sign = OPERATIONS['code.updateChange'].sign!;

    expect(sign({ ref, patch: { title: 'Otro título' } }, '🤖 ronin')).toEqual({ ref, patch: { title: 'Otro título' } });
    expect(sign({ ref, patch: { body: 'Qué cambia' } }, '🤖 ronin')).toEqual({ ref, patch: { body: 'Qué cambia\n\n---\n🤖 ronin' } });
  });

  it('puts the quick actions in the text for a notifier without them', async () => {
    const notify = new FakeNotify({ capabilities: { actions: false } });
    const to = { id: 'persona@example.com' };
    const message = { subject: 'Un PR para revisar', text: 'Está listo.', actions: [{ label: 'Abrir', url: 'https://pedidos.example.com/pr/3' }] };

    await OPERATIONS['notify.send'].run(notify, { to, message }, 'notify-1');

    expect(notify.world.sent()[0].message).toEqual({ subject: 'Un PR para revisar', text: 'Está listo.\n\nAbrir: https://pedidos.example.com/pr/3' });
  });

  it('knows only its own operations: merging is a person’s act, not a queued write', () => {
    expect(isOperation('issues.comment')).toBe(true);
    expect(isOperation('code.merge')).toBe(false);
    expect(isOperation('toString')).toBe(false);
  });

  // #501, B6d: a tracker that sees the change on its own (GitHub Issues) has nothing to link.
  it("links the work's change where the tracker can, and writes nothing where it can't", async () => {
    const ref = { connectionId: '7', kind: 'work', id: 'b6d-uuid' };
    const linked: unknown[] = [];
    const linear = { linkChange: async (...args: unknown[]) => void linked.push(args) };

    await OPERATIONS['issues.linkChange'].run(linear as never, { ref, url: 'https://x/pull/40', title: 'El total' }, 'k');
    await OPERATIONS['issues.linkChange'].run({} as never, { ref, url: 'https://x/pull/40', title: 'El total' }, 'k');

    expect(linked).toEqual([[ref, { url: 'https://x/pull/40', title: 'El total' }]]);
  });

  it('lets the work go on when the tracker refuses the link, and tries again when it only failed for now', async () => {
    const ref = { connectionId: '7', kind: 'work', id: 'b6d-uuid' };
    const refusing = { linkChange: async () => Promise.reject(new IntegrationError('invalid', 'Linear: Unable to create issue attachment')) };
    const down = { linkChange: async () => Promise.reject(new IntegrationError('transient', 'Linear no respondió')) };
    const payload = { ref, url: 'https://x/pull/40', title: 'El total' };

    await expect(OPERATIONS['issues.linkChange'].run(refusing as never, payload, 'k')).resolves.toBeUndefined();
    await expect(OPERATIONS['issues.linkChange'].run(down as never, payload, 'k')).rejects.toThrow('Linear no respondió');
  });

  it('doubles the wait with each attempt, up to an hour', () => {
    expect([1, 2, 3].map(backoffMs)).toEqual([BACKOFF_BASE_MS, 2 * BACKOFF_BASE_MS, 4 * BACKOFF_BASE_MS]);
    expect(backoffMs(20)).toBe(BACKOFF_MAX_MS);
  });
});
