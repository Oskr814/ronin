import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Access } from '@domains/access/types.js';

// What the chat says of its work's block (#1085): as the page's head says
// it, from the runner's record or the model's block, and only for a work of
// the conversation that is blocked.

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@domains/access/visible.js', () => ({ visibleRepos: async () => [{ productRepo: 'northwind/shoppingcart' }] }));
const gh = vi.hoisted(() => ({ issues: [] as object[], blocks: {} as Record<string, object> }));
vi.mock('@apps/api/dashboard/items/github.js', () => ({ repoGithub: async () => gh }));

const { blockedOf } = await import('../blocked.js');

const ACCESS: Access = { admin: true, repos: [] };
const AT = '2026-12-01T15:00:00Z';
const issue = (number: number, status: string, more: object = {}) => ({
  id: `northwind/shoppingcart#${number}`,
  key: `northwind/shoppingcart#${number}`,
  number,
  status,
  ...more,
});

describe("the chat's block", () => {
  beforeEach(() => {
    gh.issues = [];
    gh.blocks = {};
  });

  it('says why and since when, with its kind, from the runner’s record', async () => {
    // Arrange
    gh.issues = [issue(12, 'blocked')];
    gh.blocks = { 12: { reason: 'Falta información: el agente preguntó en el issue.', cause: 'needs_info', excerpt: '¿Con IVA?', url: '', at: AT } };

    // Act
    const block = await blockedOf(ACCESS, 'northwind/shoppingcart', ['northwind/shoppingcart#12', 'northwind/shoppingcart#27']);

    // Assert
    expect(block).toEqual({ at: AT, reason: 'Falta información: el agente preguntó en el issue.', cause: 'needs_info', excerpt: '¿Con IVA?' });
  });

  it('falls back on the model’s block when the runner kept none', async () => {
    // Arrange
    gh.issues = [issue(12, 'blocked', { block: { reason: 'El plan quedó vacío.', url: '', at: AT } })];

    // Act
    const block = await blockedOf(ACCESS, 'northwind/shoppingcart', ['northwind/shoppingcart#12']);

    // Assert
    expect(block).toEqual({ at: AT, reason: 'El plan quedó vacío.', cause: null, excerpt: null });
  });

  it('says nothing of a work that isn’t blocked, nor of another conversation’s', async () => {
    // Arrange
    gh.issues = [issue(12, 'in-progress'), issue(13, 'blocked')];

    // Act
    const mine = await blockedOf(ACCESS, 'northwind/shoppingcart', ['northwind/shoppingcart#12']);
    const workspace = await blockedOf(ACCESS, null, []);

    // Assert
    expect([mine, workspace]).toEqual([null, null]);
  });
});
