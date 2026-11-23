import { describe, expect, it } from 'vitest';
import { parseZones } from '@platform/agents/zones.js';
import { allowed, goesAlone } from './levels.js';
import { gateOf } from './gate.js';
import { readinessOf } from './view.js';
import type { Outcome } from './outcomes.js';

describe('levels (#739)', () => {
  it('keeps each scope under its ceiling', () => {
    expect(allowed('A1', 'free')).toBe(true);
    expect(allowed('A3', 'tacit')).toBe(true);
    expect(allowed('A3', 'free')).toBe(false);
    expect(allowed('A4', 'shadow')).toBe(false);
    expect(goesAlone('shadow')).toBe(false);
    expect(goesAlone('tacit')).toBe(true);
  });
});

describe('gateOf', () => {
  const zones = parseZones('## Zonas\n### Compartidas\n- `packages/ui/**`: componentes\n');
  const proposal = {
    files: ['apps/web/src/Orders.tsx'],
    creates: { screen: false, route: false, endpoint: false },
    schema: false,
    dependencies: [],
    integrations: [],
    approach: '',
    ruleDefined: true,
    found: true,
  };

  it('lets through a diff that stayed within the proposal and its scope', () => {
    const gate = gateOf({
      estimated: 'A1',
      proposal,
      level: 'free',
      files: [
        { path: 'apps/web/src/Orders.tsx', added: false },
        { path: 'apps/web/src/orders.test.tsx', added: true },
      ],
      zones,
    });

    expect(gate).toMatchObject({ pass: true, reasons: [] });
  });

  it('sends back to review a diff above the estimate or past the proposal', () => {
    const gate = gateOf({
      estimated: 'A1',
      proposal,
      level: 'free',
      files: [
        { path: 'apps/web/src/Orders.tsx', added: false },
        { path: 'packages/ui/src/Table.tsx', added: false },
      ],
      zones,
    });

    expect(gate.pass).toBe(false);
    expect(gate.reasons).toEqual([
      'el diff es A2 y se estimó A1 (zona compartida: packages/ui/** (componentes))',
      'tocó lo que la propuesta técnica no nombraba: packages/ui/**, packages/ui/src/Table.tsx',
    ]);
  });

  it('doesn’t let a structural diff go free, even estimated as such', () => {
    const gate = gateOf({
      estimated: 'A3',
      proposal: { ...proposal, files: ['apps/api/Migrations/1.cs'], schema: true },
      level: 'free',
      files: [{ path: 'apps/api/Migrations/1.cs', added: true }],
      zones,
    });

    expect(gate.reasons).toEqual(['A3 no llega a «libre»']);
  });
});

describe('readinessOf', () => {
  const outcome = (pr: number, over: Partial<Outcome> = {}): Outcome => ({
    repo: 'northwind/shoppingcart',
    pr,
    app: 'backoffice',
    source: 'portal',
    estimated: 'A1',
    actual: 'A1',
    reasons: [],
    deviation: null,
    files: 2,
    mergedAt: '',
    ...over,
  });

  it('is ready with enough clean cases of its own, and from shadow, a dev who agreed', () => {
    const fifteen = Array.from({ length: 15 }, (_, i) => outcome(i));
    const shadows = Array.from({ length: 15 }, (_, i) => ({ app: 'backoffice', scope: 'A1' as const, agreed: i > 0 }));

    const fromReview = readinessOf(fifteen, [], []).find((r) => r.scope === 'A1')!;
    const fromShadow = readinessOf(fifteen, [{ app: 'backoffice', scope: 'A1', level: 'shadow' }], shadows).find((r) => r.scope === 'A1')!;
    const fewer = readinessOf(fifteen.slice(1), [], []).find((r) => r.scope === 'A1')!;
    const dirty = readinessOf(
      [
        ...fifteen.slice(2),
        outcome(20, { deviation: { files: ['x'], zones: [] } }),
        outcome(21, { actual: 'A1', estimated: 'A1', deviation: { files: ['y'], zones: [] } }),
      ],
      [],
      [],
    ).find((r) => r.scope === 'A1')!;

    expect(fromReview).toMatchObject({ cases: 15, clean: 15, ready: true });
    expect(fromShadow).toMatchObject({ shadowCases: 15, shadowAgreed: 14, ready: true });
    expect(fewer.ready).toBe(false);
    expect(dirty).toMatchObject({ clean: 13, ready: false });
  });

  it('never says the team’s scope is ready', () => {
    const many = Array.from({ length: 20 }, (_, i) => outcome(i, { actual: 'A4', estimated: 'A4' }));

    expect(readinessOf(many, [], []).find((r) => r.scope === 'A4')?.ready).toBe(false);
  });
});
