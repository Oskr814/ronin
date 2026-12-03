import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repo' }) }));
vi.mock('@platform/config/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@platform/config/config.js')>();
  return { ...real, config: { ...real.config, dashboard: { ...real.config.dashboard, url: 'https://ronin.example.com' } } };
});
const replyToAsker = vi.fn();
const markProcessed = vi.fn();
vi.mock('@platform/commands/mentions.js', () => ({
  asIssueCommand: vi.fn(),
  claimTableroMentions: async (m: unknown[]) => m,
  isTableroMention: (m: { kind: string }) => m.kind === 'command',
  replyToAsker: (...a: unknown[]) => replyToAsker(...a),
  settleTableroMention: vi.fn(),
}));
vi.mock('@platform/state/processed-comments.js', () => ({ markProcessed: (...a: unknown[]) => markProcessed(...a) }));

const { answerSpecCandidate } = await import('../spec-flow.js');

describe('a /spec on GitHub (#772)', () => {
  beforeEach(() => {
    replyToAsker.mockReset();
    markProcessed.mockReset();
  });

  it("answers once with where it's asked for now, the issue's page in the tablero", async () => {
    // Arrange
    const trigger = [{ id: 5, kind: 'issue' as const, body: '@ronin /spec backoffice', reactionsEyes: 0, authorLogin: 'someone' }];

    // Act
    await answerSpecCandidate({ issueNumber: 900, appName: 'backoffice', trigger });

    // Assert
    expect(replyToAsker).toHaveBeenCalledWith(900, trigger[0], expect.stringContaining('ahora se conversa con ronin en el tablero'));
    expect(replyToAsker.mock.calls[0]![2]).toContain('https://ronin.example.com/northwind/shoppingcart/issues/900');
    expect(markProcessed).toHaveBeenCalledWith(trigger[0]);
  });
});
