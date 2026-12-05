import { describe, expect, it } from 'vitest';
import { casesIn, evidenceOf, parseProposals } from '../improve.js';
import type { RequestRecord } from '@domains/model/requests/types.js';
import type { Outcome } from '../types.js';

const since = new Date('2026-11-16T00:00:00Z');
const request = (n: number, over: Partial<RequestRecord>): RequestRecord =>
  ({
    number: n,
    repo: 'northwind/shoppingcart',
    app: 'backoffice',
    status: 'done',
    title: `Pedido ${n}`,
    updatedAt: '2026-11-20T00:00:00Z',
    ...over,
  }) as RequestRecord;

describe('the week’s evidence (#739)', () => {
  it('keeps the team’s decisions and the changes that came out worse than planned, of the repo and the week', () => {
    const requests = [
      request(1, { status: 'declined', devDecision: { kind: 'decline', by: 'ana', at: '', reason: 'Fuera del manual de marca' } }),
      request(2, { status: 'declined', updatedAt: '2026-11-01T00:00:00Z' }),
      request(3, { status: 'proposed', redirects: [{ approach: 'Con el filtro que existe', by: 'ana', at: '2026-11-18T00:00:00Z', roundsBefore: 0 }] }),
      request(4, { events: [{ kind: 'autonomy', step: 'fallback', text: 'pasa a revisión: tocó packages/ui', at: '2026-11-19T00:00:00Z' }] }),
      request(5, { status: 'declined', repo: 'contoso/contoso' }),
    ];
    const outcomes: Outcome[] = [
      {
        repo: 'northwind/shoppingcart',
        pr: 40,
        app: 'backoffice',
        source: 'portal',
        requestNumber: 4,
        estimated: 'A1',
        actual: 'A2',
        reasons: ['zona compartida: packages/ui/**'],
        deviation: null,
        files: 3,
        mergedAt: '2026-11-19T00:00:00Z',
      },
      {
        repo: 'northwind/shoppingcart',
        pr: 41,
        app: 'backoffice',
        source: 'issue',
        estimated: null,
        actual: 'A1',
        reasons: [],
        deviation: null,
        files: 1,
        mergedAt: '2026-11-19T00:00:00Z',
      },
    ];

    const evidence = evidenceOf('northwind/shoppingcart', requests, outcomes, since);

    expect(evidence.decisions.map((d) => [d.ref, d.what, d.why])).toEqual([
      ['P-1', 'rechazado', 'Fuera del manual de marca'],
      ['P-3', 'el equipo lo hizo de otra forma', 'Con el filtro que existe'],
      ['P-4', 'volvió a revisión', 'pasa a revisión: tocó packages/ui'],
    ]);
    expect(evidence.outcomes).toEqual([{ ref: '#40 (P-4)', app: 'backoffice', estimated: 'A1', actual: 'A2', reasons: ['zona compartida: packages/ui/**'] }]);
    expect(casesIn(evidence)).toBe(4);
  });

  it('reads the agent’s proposals, leaving out what’s incomplete or unknown', () => {
    const proposals = parseProposals(
      JSON.stringify({
        proposals: [
          {
            kind: 'guideline',
            target: 'DESIGN.md',
            change: '- Los botones usan las variantes del sistema.',
            why: 'Tres rechazos por color.',
            cases: ['P-1', 7],
          },
          { kind: 'instruction', target: 'read-request', change: 'Propón primero lo que existe.', why: '' },
          { kind: 'otra', target: 'x', change: 'y', why: 'z' },
        ],
      }),
    );

    expect(proposals).toEqual([
      { kind: 'guideline', target: 'DESIGN.md', change: '- Los botones usan las variantes del sistema.', why: 'Tres rechazos por color.', cases: ['P-1'] },
    ]);
    expect(() => parseProposals('{}')).toThrow(/proposals/);
  });
});
