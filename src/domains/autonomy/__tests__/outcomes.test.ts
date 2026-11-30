import { describe, expect, it } from 'vitest';
import { parseZones } from '@platform/agents/zones.js';
import { appOf, deviationOf, diffFacts } from '../outcomes.js';
import { computeAutonomy } from '../view.js';
import type { Outcome } from '../outcomes.js';

const zones = parseZones('## Zonas\n### De cuidado\n- `apps/api/Erp/**`: el ERP\n### Compartidas\n- `packages/ui/**`: componentes\n');

describe('the facts of a diff (#739)', () => {
  it('reads the schema, a dependency and something new from the paths', () => {
    const facts = diffFacts([
      { path: 'apps/api/Migrations/20261123_Comments.cs', added: true },
      { path: 'apps/api/api.csproj', added: false },
      { path: 'apps/web/src/pages/CommentsPage.tsx', added: true },
      { path: 'apps/web/src/pages/comments.test.tsx', added: true },
      { path: 'pnpm-lock.yaml', added: false },
    ]);

    expect(facts).toMatchObject({ schema: true, dependencies: true, creates: true });
    expect(facts.files).toEqual(['apps/api/Migrations/20261123_Comments.cs', 'apps/api/api.csproj', 'apps/web/src/pages/CommentsPage.tsx']);
  });

  it('doesn’t take an edited page for a new one', () => {
    expect(diffFacts([{ path: 'apps/web/src/pages/OrdersPage.tsx', added: false }]).creates).toBe(false);
  });
});

describe('deviationOf', () => {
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

  it('names the code files and zones the proposal didn’t foresee', () => {
    const deviation = deviationOf(proposal, ['apps/web/src/Orders.tsx', 'apps/web/src/orders.test.tsx', 'packages/ui/src/Table.tsx'], zones);

    expect(deviation).toEqual({ files: ['packages/ui/src/Table.tsx'], zones: ['packages/ui/**'] });
  });

  it('is null when the diff stayed within it', () => {
    expect(deviationOf(proposal, ['apps/web/src/Orders.tsx', 'apps/web/src/orders.test.tsx'], zones)).toBeNull();
  });
});

describe('appOf', () => {
  it('is the app most of the code falls in', () => {
    const paths = { backoffice: 'apps/backoffice', webapp: 'apps/web' };

    expect(appOf(['apps/web/a.ts', 'apps/web/b.ts', 'apps/backoffice/c.ts', 'apps/web/a.test.ts'], paths)).toBe('webapp');
    expect(appOf(['packages/ui/x.ts'], paths)).toBeNull();
  });
});

describe('computeAutonomy', () => {
  const outcome = (over: Partial<Outcome>): Outcome => ({
    repo: 'northwind/shoppingcart',
    pr: 1,
    app: 'backoffice',
    source: 'portal',
    estimated: 'A1',
    actual: 'A1',
    reasons: [],
    deviation: null,
    files: 2,
    mergedAt: '2026-11-23T00:00:00.000Z',
    ...over,
  });

  it('counts by the diff’s scope, the estimate against it and the deviations, per app', () => {
    const view = computeAutonomy([
      outcome({ pr: 1 }),
      outcome({ pr: 2, actual: 'A2', deviation: { files: ['x'], zones: [] } }),
      outcome({ pr: 3, estimated: 'A3', actual: 'A2' }),
      outcome({ pr: 4, source: 'issue', estimated: null, actual: 'A3' }),
      outcome({ pr: 5, app: 'webapp' }),
    ]);

    expect(view.apps.map((a) => a.app)).toEqual(['backoffice', 'webapp']);
    expect(view.apps[0]).toMatchObject({ total: 4, byScope: { A1: 1, A2: 2, A3: 1, A4: 0 }, estimated: 3, under: 1, over: 1, deviations: 1 });
    expect(view.apps[0].matrix.A1).toEqual({ A1: 1, A2: 1, A3: 0, A4: 0 });
  });
});
