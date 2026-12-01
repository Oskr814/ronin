import { describe, expect, it } from 'vitest';
import { precedentsLine, precedentsOf } from '../precedents.js';
import type { PortalRequest } from '../requests.js';

const request = (n: number, fields: Partial<PortalRequest>): PortalRequest =>
  ({
    number: n,
    repo: 'northwind/shoppingcart',
    app: 'backoffice',
    status: 'done',
    title: `Pedido ${n}`,
    updatedAt: `2026-11-${String(n).padStart(2, '0')}T00:00:00Z`,
    ...fields,
  }) as PortalRequest;

describe('precedentsOf (#739)', () => {
  it('keeps the app’s declined and team-resolved requests, newest first, with the team’s reason', () => {
    const requests = [
      request(1, { status: 'declined', devDecision: { kind: 'decline', by: 'ana', at: '', reason: 'El azul no es del manual de marca' } }),
      request(2, { status: 'resolved' }),
      request(3, { status: 'declined', closeNote: { text: 'Ya se resolvió en otro pedido', by: 'ana', at: '' } }),
      request(4, { status: 'done' }),
      request(5, { status: 'declined', app: 'webapp' }),
      request(6, { status: 'declined', repo: 'contoso/contoso' }),
      request(7, { status: 'declined' }),
      request(8, { status: 'proposed', redirects: [{ approach: 'Con el dato que ya existe', by: 'ana', at: '', roundsBefore: 1 }] }),
    ];

    const precedents = precedentsOf(requests, { repo: 'northwind/shoppingcart', app: 'backoffice', exclude: 7 });

    expect(precedents.map((p) => [p.number, p.outcome, p.reason])).toEqual([
      [8, 'redirected', 'Con el dato que ya existe'],
      [3, 'declined', 'Ya se resolvió en otro pedido'],
      [2, 'resolved', undefined],
      [1, 'declined', 'El azul no es del manual de marca'],
    ]);
  });

  it('tells the run, fenced as data, and nothing when there are none', () => {
    const line = precedentsLine('backoffice', [{ number: 3, title: 'Botón azul', outcome: 'declined', reason: 'Fuera del manual', at: '' }]);

    expect(line).toContain('<<<PRECEDENTS_START>>>\n- P-3 · rechazado · Botón azul · motivo: Fuera del manual\n<<<PRECEDENTS_END>>>');
    expect(precedentsLine('backoffice', [])).toBe('');
  });
});
