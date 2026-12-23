import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeIssues } from '../fakes/issues.js';

const project = { repo: 'northwind/shoppingcart' };
const state = vi.hoisted(() => ({ tracker: null as unknown }));
vi.mock('./issues-of.js', () => ({ issuesOf: async () => state.tracker }));

const { findIssues } = await import('./find-issues.js');

let linear: FakeIssues;

beforeEach(() => {
  linear = new FakeIssues({ connectionId: 'conn-linear' });
  state.tracker = { connectionId: 'conn-linear', integration: 'linear', issues: linear, project };
});

describe('findIssues', () => {
  it("looks in the workspace's tracker, and says what people call each one", async () => {
    const made = await linear.create({ title: 'El total redondea mal', body: '', project }, 'k1');
    await linear.create({ title: 'Roles', body: '', project }, 'k2');

    const found = await findIssues(project.repo, 'redondea');

    expect(found.tracker).toBe('linear');
    expect(found.issues).toEqual([{ issue: made.key, title: 'El total redondea mal', state: expect.any(String), url: made.url }]);
  });
});
