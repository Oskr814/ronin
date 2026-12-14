import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';

// The repo's code integration is a fake one (#970). What the person marked
// as viewed is what Archivos keeps of them (files.ts), maybe from before the push.
let fake = new FakeCode();
const ANA = { id: 'u-ana', login: 'ana' };
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async (repo: string) => ({
    connectionId: fake.connectionId,
    integration: 'fake',
    site: '',
    code: fake,
    project: { repo },
    change: (n: number) => fake.changeRef({ repo }, n),
  }),
}));
const expired = vi.fn();
let kept: string[] = [];
vi.mock('../files.js', () => ({
  personOf: async () => ANA,
  personFiles: async () => ({ viewed: kept, review: null }),
  expirePersonFiles: (...args: unknown[]) => expired(...args),
}));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { visitFiles, visitPr } = await import('../visits.js');

// The head of a PR each person last saw in Archivos (#955), against a real Postgres.
const REPO = 'northwind/shoppingcart';
const PROJECT = { repo: REPO };
const ENTRY = { productRepo: REPO, productRepoPath: '/tmp/x' };

describe.skipIf(!TEST_DATABASE_URL)('the last visit to a PR', () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('pr_visits').execute();
    fake = new FakeCode();
    expired.mockReset();
    kept = [];
  });

  it('keeps each person’s own, and says the one before only when it was another', async () => {
    const first = await visitPr(db, 'ana', REPO, 12, 'a'.repeat(40));

    const same = await visitPr(db, 'ana', REPO, 12, 'a'.repeat(40));
    const moved = await visitPr(db, 'ana', REPO, 12, 'b'.repeat(40));
    const luis = await visitPr(db, 'luis', REPO, 12, 'b'.repeat(40));

    expect(first).toBeNull();
    expect(same).toBeNull();
    expect(moved).toBe('a'.repeat(40));
    expect(luis).toBeNull();
  });

  it('unmarks as viewed only the files that changed since the last visit', async () => {
    fake.world.push(PROJECT, 'main', { 'README.md': 'hola\n' });
    const before = fake.world.push(PROJECT, 'total', { 'src/a.ts': 'uno\n', 'src/b.ts': 'dos\n' }, { from: 'main' });
    const ref = await fake.openChange({ project: PROJECT, branch: 'total', base: 'main', title: 'El total', body: '' });
    const pr = Number(ref.id.split('#')[1]);
    kept = ['src/a.ts', 'src/b.ts'];
    await visitFiles(db, ENTRY, pr, 'ana', before);
    const after = fake.world.push(PROJECT, 'total', { 'src/a.ts': 'UNO\n', 'src/c.ts': 'tres\n' });
    const unmarked = vi.spyOn(fake.viewed!, 'setFileViewed');

    const visit = await visitFiles(db, ENTRY, pr, 'ana', after);

    expect(visit).toEqual({ since: before, unviewed: ['src/a.ts'] });
    expect(unmarked.mock.calls.map(([on, as, path, viewed]) => [on.id, as, path, viewed])).toEqual([[ref.id, ANA, 'src/a.ts', false]]);
    expect(expired).toHaveBeenCalledWith('ana', REPO, pr);
  });

  it('counts the visit though the integration doesn’t answer', async () => {
    fake.world.push(PROJECT, 'main', { 'README.md': 'hola\n' });
    const ref = await fake.openChange({ project: PROJECT, branch: 'main', base: 'main', title: 'Otro', body: '' });
    const pr = Number(ref.id.split('#')[1]);
    await visitPr(db, 'ana', REPO, pr, 'a'.repeat(40));
    fake.failures.failNext('compareFiles', new IntegrationError('transient', 'no responde'));

    const visit = await visitFiles(db, ENTRY, pr, 'ana', 'b'.repeat(40));

    expect(visit).toEqual({ since: 'a'.repeat(40), unviewed: [] });
    expect(await visitPr(db, 'ana', REPO, pr, 'b'.repeat(40))).toBeNull();
  });
});
