import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';

// The code integration of every repo is a fake one (#970); a person is who
// `people` says, and anyone else hasn't connected an account.
let fake = new FakeCode();
const people = new Map<string, IdentityRef>();
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async (repo: string) => ({
    connectionId: fake.connectionId,
    integration: 'fake',
    site: '',
    code: fake,
    project: { repo },
    change: (n: number) => fake.changeRef({ repo }, n),
  }),
  personIdentity: async (login: string) => {
    const found = people.get(login);
    if (!found) throw new IntegrationError('unauthorized', 'conecta tu cuenta');
    return found;
  },
}));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { expireFiles, fileContent, MAX_CONTENT_BYTES, personFiles, prFiles, resetFilesCache, warmPrFiles } = await import('../files.js');

const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };
const PROJECT = { repo: 'acme/product' };
const ANA: IdentityRef = { id: 'u-ana', login: 'ana-dev' };
const BETO: IdentityRef = { id: 'u-beto', login: 'beto-dev' };

let pr: ExternalRef;
let number: number;

async function openPr(): Promise<void> {
  fake.world.push(PROJECT, 'main', { 'src/a.ts': 'a\n' });
  fake.world.push(PROJECT, 'orden', { 'src/a.ts': 'b\n' });
  pr = await fake.openChange({ project: PROJECT, branch: 'orden', base: 'main', title: 'Ordenar', body: '' });
  number = Number(pr.id.split('#')[1]);
}

beforeEach(async () => {
  resetFilesCache();
  fake = new FakeCode();
  people.clear();
  people.set('ana-dev', ANA);
  people.set('beto-dev', BETO);
  await openPr();
});

describe('prFiles', () => {
  it('reads the files, the threads and who opened the PR', async () => {
    // Arrange
    fake.world.comment(pr, '¿Por qué b?', BETO, { path: 'src/a.ts', line: 1 });

    // Act
    const data = await prFiles(ENTRY, number);

    // Assert
    expect(data.files.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(data.author).toBe('ronin[bot]');
    expect(data.headSha).toBe((await fake.getChange(pr)).headSha);
    expect(data.threads).toEqual([
      expect.objectContaining({ path: 'src/a.ts', subject: 'line', side: 'RIGHT', line: 1, isResolved: false, isOutdated: false }),
    ]);
    expect(data.threads[0]!.comments).toEqual([expect.objectContaining({ author: 'beto-dev', body: '¿Por qué b?' })]);
    expect(typeof data.threads[0]!.comments[0]!.id).toBe('string');
  });

  it('serves a fresh read from the cache, and reads again once a run changed it or a write expired it', async () => {
    // Arrange
    const t = Date.now();
    const reads = vi.spyOn(fake, 'changeFiles');

    // Act
    await prFiles(ENTRY, number, 0, t);
    await prFiles(ENTRY, number, 0, t + 1000);
    const cached = reads.mock.calls.length;
    await prFiles(ENTRY, number, Date.now() + 60_000, t + 2000);
    const afterRun = reads.mock.calls.length;
    // A write (#368): read again right away, and the next request waits for it.
    const head = fake.world.push(PROJECT, 'orden', { 'src/a.ts': 'c\n' });
    expireFiles('acme/product', number, { wait: true });
    const fresh = await prFiles(ENTRY, number);

    // Assert
    expect(cached).toBe(1);
    expect(afterRun).toBe(2);
    expect(fresh.headSha).toBe(head);
    expect(reads).toHaveBeenCalledTimes(3);
  });

  it('keeps what it had and says what the integration answered when a read fails', async () => {
    // Arrange
    const t = Date.now();
    await prFiles(ENTRY, number, 0, t);
    const reads = vi.spyOn(fake, 'discussion');
    fake.failures.failNext('discussion', new IntegrationError('transient', 'HTTP 502\nmás detalle'));

    // Act
    const served = await prFiles(ENTRY, number, Date.now() + 60_000, t + 1000);
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const after = await prFiles(ENTRY, number, 0, Date.now());

    // Assert
    expect(served).not.toHaveProperty('error');
    expect(after).toMatchObject({ files: [expect.objectContaining({ path: 'src/a.ts' })], error: 'HTTP 502' });
  });
});

describe('fileContent', () => {
  it('reads a file at a commit once', async () => {
    // Arrange
    const head = (await prFiles(ENTRY, number)).headSha;
    const reads = vi.spyOn(fake, 'fileAt');

    // Act
    const first = await fileContent(ENTRY, head, 'src/a.ts');
    const again = await fileContent(ENTRY, head, 'src/a.ts');

    // Assert
    expect([first, again]).toEqual(['b\n', 'b\n']);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(reads).toHaveBeenCalledWith(PROJECT, head, 'src/a.ts');
  });

  it('is null for a file too big to show whole', async () => {
    // Arrange
    const head = fake.world.push(PROJECT, 'orden', { 'big.json': 'x'.repeat(MAX_CONTENT_BYTES + 1) });

    // Act
    const text = await fileContent(ENTRY, head, 'big.json');

    // Assert
    expect(text).toBeNull();
  });

  it("doesn't keep a failed read", async () => {
    // Arrange
    const head = (await prFiles(ENTRY, number)).headSha;
    fake.failures.failNext('fileAt', new IntegrationError('transient', 'HTTP 404'));

    // Act
    const failed = await fileContent(ENTRY, head, 'src/a.ts').catch((e: unknown) => e);
    const text = await fileContent(ENTRY, head, 'src/a.ts');

    // Assert
    expect(failed).toBeInstanceOf(IntegrationError);
    expect(text).toBe('b\n');
  });
});

describe('personFiles', () => {
  it('reads the files the person marked as viewed and their pending review, as them', async () => {
    // Arrange
    await fake.viewed!.setFileViewed(pr, ANA, 'src/a.ts', true);
    await fake.pendingReviews!.addPendingComment(pr, ANA, { path: 'src/a.ts', lines: { side: 'head', line: 1 } }, 'Sobra.');

    // Act
    const mine = await personFiles('ana-dev', 'acme/product', number);
    const other = await personFiles('beto-dev', 'acme/product', number);

    // Assert
    expect(mine.viewed).toEqual(['src/a.ts']);
    expect(mine.review?.threads.flatMap((t) => t.comments.map((c) => c.body))).toEqual(['Sobra.']);
    expect(other).toEqual({ viewed: [], review: null });
  });

  it('has nothing of a person without an account connected', async () => {
    // Act
    const mine = await personFiles('nadie', 'acme/product', number);

    // Assert
    expect(mine).toEqual({ viewed: [], review: null });
  });

  it("reads nothing the integration doesn't have", async () => {
    // Arrange
    fake = new FakeCode({ capabilities: { pendingReview: false, viewedFiles: false } });
    await openPr();

    // Act
    const mine = await personFiles('ana-dev', 'acme/product', number);

    // Assert
    expect(mine).toEqual({ viewed: [], review: null });
  });
});

// #504: opening a PR's page reads ahead what Archivos asks for.
describe('warmPrFiles', () => {
  it("reads the PR's files and the person's own, which Archivos then gets without asking again", async () => {
    // Arrange
    const files = vi.spyOn(fake, 'changeFiles');
    const viewed = vi.spyOn(fake.viewed!, 'viewedFiles');

    // Act
    await warmPrFiles(ENTRY, number, { login: 'ana-dev' });
    await Promise.all([prFiles(ENTRY, number), personFiles('ana-dev', 'acme/product', number)]);

    // Assert
    expect(files).toHaveBeenCalledTimes(1);
    expect(viewed).toHaveBeenCalledTimes(1);
  });

  it('reads nothing that is already kept, even once it is old, so the page asking every 30 s costs nothing', async () => {
    // Arrange
    await prFiles(ENTRY, number, 0, Date.now() - 10 * 60_000);
    await personFiles('ana-dev', 'acme/product', number);
    const files = vi.spyOn(fake, 'changeFiles');
    const viewed = vi.spyOn(fake.viewed!, 'viewedFiles');

    // Act
    await warmPrFiles(ENTRY, number, { login: 'ana-dev' });

    // Assert
    expect(files).not.toHaveBeenCalled();
    expect(viewed).not.toHaveBeenCalled();
  });

  it("reads each person's own apart", async () => {
    // Arrange
    const viewed = vi.spyOn(fake.viewed!, 'viewedFiles');

    // Act
    await warmPrFiles(ENTRY, number, { login: 'ana-dev' });
    await warmPrFiles(ENTRY, number, { login: 'beto-dev' });

    // Assert
    expect(viewed).toHaveBeenCalledTimes(2);
    expect(viewed).toHaveBeenLastCalledWith(fake.changeRef(PROJECT, number), BETO);
  });
});
