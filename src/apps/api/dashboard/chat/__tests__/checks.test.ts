import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';

// The CI of a pull request from the chat (#1190, read.checks): its checks,
// the end of the failed ones' log, and no credential in it. Invented data.

const REPO = 'northwind/shoppingcart';

const ci = vi.hoisted(() => ({ on: true, failed: [] as Array<{ name: string; log: string; url?: string }> }));

vi.mock('@apps/api/dashboard/items/service.js', () => ({
  prOfItem: async (_access: unknown, id: string) => (id === `${REPO}#27` || id === `${REPO}#12` ? { entry: { productRepo: REPO }, prNumber: 27 } : null),
}));

vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async (repo: string) => ({
    project: { repo },
    change: (n: number) => ({ id: String(n) }),
    code: {
      getChange: async () => ({
        headSha: 'c0ffee',
        checks: [
          { name: 'test', state: 'failure', url: 'https://example.test/actions/runs/1/job/2' },
          { name: 'lint', state: 'success' },
        ],
      }),
      ...(ci.on ? { ci: { failedChecks: async () => ci.failed } } : {}),
    },
  }),
}));

const { readChecks, NO_PR } = await import('../actions/checks.js');
const { maskCredentials } = await import('@platform/mask-credentials.js');

const person = { access: { repos: [{ repo: REPO }] }, session: { login: 'persona' } } as unknown as Person;

describe('read.checks', () => {
  beforeEach(() => {
    ci.on = true;
    ci.failed = [];
  });

  it('gives the checks of the head and the end of the log of the failed ones, from the PR or its issue', async () => {
    // Arrange
    ci.failed = [{ name: 'test', log: `${'x'.repeat(9_000)}\nFAIL cart.test.ts`, url: 'https://example.test/actions/runs/1/job/2' }];

    // Act
    const fromPr = await readChecks(person, `${REPO}#27`);
    const fromIssue = await readChecks(person, `${REPO}#12`);

    // Assert
    expect(fromIssue).toEqual(fromPr);
    const result = (fromPr as { result: Record<string, any> }).result;
    expect(result.pr).toBe(27);
    expect(result.checks.map((c: { name: string; state: string }) => [c.name, c.state])).toEqual([
      ['test', 'failure'],
      ['lint', 'success'],
    ]);
    expect(result.failed[0].log.startsWith('[…principio recortado]')).toBe(true);
    expect(result.failed[0].log.endsWith('FAIL cart.test.ts')).toBe(true);
    expect(result.failed[0].log.length).toBeLessThan(8_100);
  });

  it('says when the item has no pull request the person sees', async () => {
    // Act
    const read = await readChecks(person, `${REPO}#99`);

    // Assert
    expect(read).toEqual({ why: NO_PR });
  });

  it('says there are no logs when the CI is not the host’s', async () => {
    // Arrange
    ci.on = false;

    // Act
    const read = (await readChecks(person, `${REPO}#27`)) as { result: Record<string, unknown> };

    // Assert
    expect(read.result.failed).toEqual([]);
    expect(read.result.note).toContain('no hay logs');
  });

  it('masks what looks like a credential in a log', () => {
    // Arrange
    const log = [
      'token ghp_abcdefghijklmnopqrstuvwxyz0123',
      'DATABASE_URL=postgres://app:s3cr3tpass@db:5432/app',
      'Authorization: Bearer abcdef0123456789abcdef',
      'API_KEY=abcd1234efgh',
      'tests: 3 passed',
    ].join('\n');

    // Act
    const masked = maskCredentials(log);

    // Assert
    expect(masked).not.toMatch(/ghp_abc|s3cr3tpass|abcdef0123456789|abcd1234efgh/);
    expect(masked).toContain('tests: 3 passed');
    expect(masked).toContain('postgres://app:[oculto]@db:5432/app');
  });
});
