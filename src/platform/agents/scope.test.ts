import { describe, expect, it } from 'vitest';
import { countsAsCode, higher, parseTechnical, proposalFacts, scopeOf, type ChangeFacts } from './scope.js';
import { parseZones } from './zones.js';

const zones = parseZones(
  [
    '## Zonas',
    '### Del equipo',
    '- `apps/api/Auth/**`: inicio de sesión',
    '### De cuidado',
    '- `**/Migrations/**`: el esquema',
    '- `apps/api/Erp/**`: el ERP',
    '### Compartidas',
    '- `packages/ui/**`: componentes de todas las apps',
  ].join('\n'),
);

const facts = (over: Partial<ChangeFacts>): ChangeFacts => ({
  files: ['apps/web/src/Orders.tsx'],
  creates: false,
  schema: false,
  dependencies: false,
  integrations: false,
  found: true,
  ...over,
});

describe('scopeOf (#739)', () => {
  it('is A1 for a few files of what exists', () => {
    expect(scopeOf(facts({ files: ['apps/web/src/Orders.tsx', 'apps/web/src/orders.test.tsx'] }), zones)).toEqual({ scope: 'A1', reasons: [] });
  });

  it('is A2 for something new, a shared component, or more files than a small change', () => {
    expect(scopeOf(facts({ creates: true }), zones).scope).toBe('A2');
    expect(scopeOf(facts({ files: ['packages/ui/src/Button.tsx'] }), zones)).toEqual({
      scope: 'A2',
      reasons: ['zona compartida: packages/ui/** (componentes de todas las apps)'],
    });
    const many = Array.from({ length: 11 }, (_, i) => `apps/web/src/f${i}.ts`);
    expect(scopeOf(facts({ files: many }), zones).reasons).toEqual(['11 archivos']);
  });

  it('doesn’t count tests, stories, assets or lockfiles toward the size', () => {
    const noise = ['a.test.ts', 'b.stories.tsx', 'logo.svg', 'pnpm-lock.yaml', 'api.Tests/X.cs', 'e2e/flow.spec.ts'];

    expect(noise.filter(countsAsCode)).toEqual([]);
    expect(scopeOf(facts({ files: [...noise, ...noise, 'apps/web/a.ts'] }), zones).scope).toBe('A1');
  });

  it('doesn’t count what’s generated or ronin’s own specs', () => {
    const generated = ['apps/api/shop-api/shop-api.xml', 'docs/ronin/specs/2026-11-26-algo/spec.md'];

    expect(generated.filter(countsAsCode)).toEqual([]);
    expect(countsAsCode('apps/api/shop-api/Config/settings.xml')).toBe(true);
  });

  it('is A3 for the schema, a dependency, an integration or a careful zone', () => {
    expect(scopeOf(facts({ schema: true }), zones).reasons).toEqual(['cambia el esquema de la base']);
    expect(scopeOf(facts({ dependencies: true, creates: true }), zones).scope).toBe('A3');
    expect(scopeOf(facts({ files: ['apps/api/Erp/Orders.cs'] }), zones).reasons).toEqual(['zona de cuidado: apps/api/Erp/** (el ERP)']);
    expect(scopeOf(facts({ files: ['apps/api/Migrations/0042.cs'] }), zones).scope).toBe('A3');
  });

  it('is A4 for a team zone or a change nobody could place, whatever else it is', () => {
    expect(scopeOf(facts({ files: ['apps/api/Auth/Login.cs'], schema: true }), zones)).toEqual({
      scope: 'A4',
      reasons: ['zona del equipo: apps/api/Auth/** (inicio de sesión)'],
    });
    expect(scopeOf(facts({ found: false }), zones).reasons).toEqual(['no se encontró dónde va el cambio']);
  });

  it('without zones, still reads the size and what’s new', () => {
    expect(scopeOf(facts({ files: ['packages/ui/src/Button.tsx'] }), []).scope).toBe('A1');
    expect(scopeOf(facts({ schema: true }), []).scope).toBe('A3');
  });
});

describe('parseTechnical', () => {
  it('reads what the agent plans to touch; a rule nobody defined doesn’t make it the team’s', () => {
    const p = parseTechnical({
      files: ['./apps/web/src/Orders.tsx', 'apps/api/OrdersService.cs', 7],
      creates: { endpoint: true },
      schema: false,
      dependencies: [],
      integrations: [],
      approach: 'Con el dato que ya trae cada pedido',
      ruleDefined: false,
    });

    expect(p).toEqual({
      files: ['apps/web/src/Orders.tsx', 'apps/api/OrdersService.cs'],
      creates: { screen: false, route: false, endpoint: true },
      schema: false,
      dependencies: [],
      integrations: [],
      approach: 'Con el dato que ya trae cada pedido',
      ruleDefined: false,
      found: true,
    });
    expect(scopeOf(proposalFacts(p!), zones).scope).toBe('A2');
  });

  it('is null without files, unless it says it couldn’t find where', () => {
    expect(parseTechnical({ files: [] })).toBeNull();
    expect(parseTechnical('nada')).toBeNull();
    expect(parseTechnical({ files: [], found: false })?.found).toBe(false);
  });

  it('only goes up', () => {
    expect(higher('A1', 'A3')).toBe('A3');
    expect(higher('A4', 'A2')).toBe('A4');
  });
});
