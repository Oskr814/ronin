import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentModel } from '@platform/integrations/contract/agent.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';

// The models the chat offers with a workspace's agent (#959), and the name
// of the one a session runs with: Codex's are its account's, not ronin's sizes.

const lists = vi.hoisted(() => ({ byAccount: new Map<string, unknown>(), asked: [] as unknown[] }));
vi.mock('@platform/agents/agent-models.js', async (original) => ({
  ...(await original<object>()),
  agentModelsOf: async (integration: string, account: string) => lists.byAccount.get(`${integration}:${account}`) ?? null,
}));
vi.mock('@domains/workspaces/agent-models.js', () => ({
  readModelsOnce: (request: unknown, known: unknown) => lists.asked.push([request, known]),
}));

const { chatModelName, codexModelName, modelsOf } = await import('../models.js');

const CODEX: AgentModel[] = [
  { value: 'gpt-6-codex', name: 'GPT-6 Codex', default: true, efforts: ['low', 'medium', 'high', 'xhigh'] },
  { value: 'gpt-6-codex-mini', name: 'GPT-6 Codex Mini', efforts: ['medium', 'high'] },
];
const entry = { productRepo: 'northwind/shoppingcart', codex: { account: 'trabajo', home: '/data/codex/trabajo' } } as RepoEntry;
const stored = (models: AgentModel[]) => ({
  integration: 'codex',
  account: 'trabajo',
  models,
  measuredAt: null,
  triedAt: '2026-12-14T10:00:00Z',
  error: null,
  small: null,
  chosen: null as string[] | null,
  fresh: [],
});

beforeEach(() => {
  lists.byAccount.clear();
  lists.asked = [];
});

describe('codexModelName', () => {
  it("says a size with the account's model for it, as its process runs it", () => {
    // Act
    const names = ['medium', 'small', 'large', 'sonnet'].map((size) => codexModelName(size, CODEX));

    // Assert
    expect(names).toEqual(['gpt-6-codex-mini', 'gpt-6-codex-mini', 'gpt-6-codex', 'gpt-6-codex-mini']);
  });

  it('leaves a model of Codex as it is, and says none when the list does not tell', () => {
    // Act
    const own = codexModelName('gpt-6-codex', CODEX);
    const unknown = codexModelName('medium', []);

    // Assert
    expect(own).toBe('gpt-6-codex');
    expect(unknown).toBe('');
  });
});

describe('chatModelName', () => {
  it("with Codex, a size by the account's kept list; with Claude, by its alias", async () => {
    // Arrange
    lists.byAccount.set('codex:trabajo', stored(CODEX));

    // Act
    const codex = await chatModelName('medium', entry);
    const claude = await chatModelName('large', { productRepo: 'northwind/shoppingcart' } as RepoEntry);

    // Assert
    expect(codex).toBe('gpt-6-codex-mini');
    expect(claude).toBe('opus');
  });
});

describe('modelsOf', () => {
  it("offers a Codex account's list, and asks for nothing", async () => {
    // Arrange
    lists.byAccount.set('codex:trabajo', stored(CODEX));

    // Act
    const models = await modelsOf(entry);

    // Assert
    expect(models.map((m) => m.id)).toEqual(['gpt-6-codex', 'gpt-6-codex-mini']);
    expect(lists.asked).toEqual([]);
  });

  it("offers only the ones used of a gateway's, and the session's own though it was taken out", async () => {
    // Arrange
    lists.byAccount.set('codex:trabajo', { ...stored(CODEX), chosen: ['gpt-6-codex-mini'] });

    // Act
    const used = await modelsOf(entry, 'gpt-6-codex-mini');
    const removed = await modelsOf(entry, 'gpt-6-codex');

    // Assert
    expect(used.map((m) => m.id)).toEqual(['gpt-6-codex-mini']);
    expect(removed.map((m) => [m.id, m.removed ?? false])).toEqual([
      ['gpt-6-codex', true],
      ['gpt-6-codex-mini', false],
    ]);
  });

  it('without the list of a Codex account, offers none and asks it to be read', async () => {
    // Act
    const models = await modelsOf(entry);

    // Assert
    expect(models).toEqual([]);
    expect(lists.asked).toEqual([[{ integration: 'codex', account: 'trabajo', dir: '/data/codex/trabajo' }, null]]);
  });

  it("without the list of a Claude account, offers ronin's names and asks for nothing", async () => {
    // Act
    const models = await modelsOf({ productRepo: 'northwind/shoppingcart' } as RepoEntry);

    // Assert
    expect(models.map((m) => m.id)).toEqual(['opus', 'sonnet', 'haiku']);
    expect(lists.asked).toEqual([]);
  });
});
