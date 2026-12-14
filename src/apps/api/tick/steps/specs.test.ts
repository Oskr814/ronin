import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LabeledPull } from '@platform/integrations/github/legacy-labels.js';

// The spec PRs handed to ronin before the model (#970), read once with the
// repo's GitHub connection: the labels aren't the contract's.
const github = vi.hoisted(() => ({
  actor: { profile: 'service_account', identity: { id: '1', login: 'ronin-agent' } as { id: string; login: string } | null },
  pulls: [] as LabeledPull[],
  labels: {} as Record<number, string[]>,
  client: {} as object | null,
}));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => ({ code: { actor: github.actor } }) }));
vi.mock('@platform/integrations/github/legacy-labels.js', () => ({
  githubClientOf: () => github.client,
  openPullsWithLabels: async () => github.pulls,
  labelsOf: async (_client: unknown, _repo: string, n: number) => github.labels[n] ?? [],
}));

const { legacySpecPrStates, specStateOfLabels } = await import('./specs.js');

const pull = (number: number, headRefName: string, labels: string[], who: { author?: string; assignees?: string[] } = {}): LabeledPull => ({
  number,
  headRefName,
  labels,
  author: who.author ?? 'ana',
  assignees: who.assignees ?? [],
});

beforeEach(() => {
  github.actor = { profile: 'service_account', identity: { id: '1', login: 'ronin-agent' } };
  github.pulls = [];
  github.labels = {};
  github.client = {};
});

describe('specStateOfLabels', () => {
  it('reads the state a spec PR had in its labels, before the model', () => {
    // Act
    const states = [['ronin:in-progress'], ['ronin', 'ronin:done'], ['ronin:blocked'], ['ronin']].map(specStateOfLabels);

    // Assert
    expect(states).toEqual(['in-progress', 'done', 'blocked', null]);
  });
});

describe('legacySpecPrStates', () => {
  it('as a GitHub App, finds its spec PRs by their author, handed unless a label says how they went', async () => {
    // Arrange
    github.actor = { profile: 'app', identity: { id: '9', login: 'ronin-tienda[bot]' } };
    github.pulls = [
      pull(5, 'ronin/9/spec', [], { author: 'ronin-tienda[bot]' }),
      pull(6, 'ronin/9/slice-1', [], { author: 'ronin-tienda[bot]' }),
      pull(7, 'ronin/8/spec', ['ronin:blocked'], { author: 'ronin-tienda[bot]' }),
      pull(8, 'ronin/7/spec', []),
    ];
    github.labels = { 40: ['ronin:done'] };

    // Act
    const states = await legacySpecPrStates('northwind/shoppingcart', [40]);

    // Assert
    expect(states).toEqual(
      new Map([
        [5, 'ready'],
        [7, 'blocked'],
        [40, 'done'],
      ]),
    );
  });

  it("with an account, the ones assigned to it; another's without a state label isn't brought", async () => {
    // Arrange
    github.pulls = [pull(14, 'specs/carrito', [], { assignees: ['ronin-agent'] }), pull(15, 'specs/otro', [])];

    // Act
    const states = await legacySpecPrStates('northwind/shoppingcart', [40]);

    // Assert
    expect(states).toEqual(new Map([[14, 'ready']]));
  });

  it('brings nothing where the code is not on GitHub', async () => {
    // Arrange
    github.client = null;
    github.pulls = [pull(14, 'specs/carrito', [], { assignees: ['ronin-agent'] })];

    // Act
    const states = await legacySpecPrStates('northwind/shoppingcart', [40]);

    // Assert
    expect(states.size).toBe(0);
  });
});
