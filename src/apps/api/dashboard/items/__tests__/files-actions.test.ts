import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';

// The repo's code integration is a fake one (#970); a person is who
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

// What's asked of ronin goes to it straight (#446, the only way since #831).
const askRonin = vi.fn();
const autoMergeDirect = vi.fn();
vi.mock('../decision.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../decision.js')>()),
  askRonin: (...args: unknown[]) => askRonin(...args),
}));
vi.mock('../actions.js', () => ({ autoMergeDirect: (...args: unknown[]) => autoMergeDirect(...args) }));

const { FilesActionError, runFilesAction } = await import('../files-actions.js');
const { prFiles, resetFilesCache } = await import('../files.js');

type Files = Awaited<ReturnType<typeof prFiles>>;

const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };
const PROJECT = { repo: 'acme/product' };
const SESSION = { login: 'oskr814', token: '' };
const OSKR: IdentityRef = { id: 'u-oskr', login: 'Oskr814' };
const BETO: IdentityRef = { id: 'u-beto', login: 'beto-dev' };

let pr: ExternalRef;
let number: number;
let head: string;
let files: Files;

const run = (body: Record<string, unknown>, given: Files = files) => runFilesAction(ENTRY, number, given, SESSION, body, 'ronin-agent');
const kept = (body: Record<string, unknown>, pending: Awaited<ReturnType<NonNullable<FakeCode['pendingReviews']>['pendingReview']>>) =>
  runFilesAction(ENTRY, number, files, SESSION, body, 'ronin-agent', pending);
const read = async () => {
  resetFilesCache();
  files = await prFiles(ENTRY, number);
};
const sent = () => fake.world.comments(pr);
const reviews = async () => (await fake.discussion(pr)).reviews.map((r) => ({ by: r.author?.login, state: r.state, body: r.body }));
const mine = () => fake.pendingReviews!.pendingReview(pr, OSKR);

async function openPr(opts: { by?: IdentityRef } = {}): Promise<void> {
  fake.world.push(PROJECT, 'main', { 'src/a.ts': '1\n2\n3\n4\n5\n' });
  head = fake.world.push(PROJECT, 'orden', { 'src/a.ts': '1\n2\nx\n4\n5\n' });
  pr = await fake.openChange({ project: PROJECT, branch: 'orden', base: 'main', title: 'Ordenar', body: '' });
  number = Number(pr.id.split('#')[1]);
  if (opts.by) fake.changes.get(pr.id)!.author = opts.by;
  fake.world.comment(pr, '¿Por qué x?', BETO, { path: 'src/a.ts', line: 3 });
  await read();
}

beforeEach(async () => {
  fake = new FakeCode();
  people.clear();
  people.set('oskr814', OSKR);
  askRonin.mockReset().mockResolvedValue({ command: { id: 'C1' } });
  autoMergeDirect.mockReset().mockResolvedValue({ id: 'AM' });
  await openPr();
});

describe('runFilesAction', () => {
  it('comments a line, a range or the file, as the person', async () => {
    // Act
    await run({ action: 'comment', path: 'src/a.ts', commitId: head, side: 'RIGHT', line: 5, startLine: 3, text: ' ok ' });
    await run({ action: 'comment', path: 'src/a.ts', commitId: head, subject: 'file', text: 'todo el archivo' });

    // Assert
    expect(sent().slice(1)).toEqual([
      { body: 'ok', author: OSKR, line: { path: 'src/a.ts', line: 5 } },
      { body: 'todo el archivo', author: OSKR, line: null },
    ]);
  });

  it("refuses what isn't this PR's or isn't a line", async () => {
    // Act
    const refused = await Promise.all(
      [
        { action: 'comment', path: '.env', commitId: head, side: 'RIGHT', line: 1, text: 'x' },
        { action: 'comment', path: 'src/a.ts', commitId: 'HEAD', side: 'RIGHT', line: 1, text: 'x' },
        { action: 'comment', path: 'src/a.ts', commitId: head, side: 'UP', line: 1, text: 'x' },
        { action: 'comment', path: 'src/a.ts', commitId: head, side: 'RIGHT', line: 2, startLine: 5, text: 'x' },
        { action: 'comment', path: 'src/a.ts', commitId: head, side: 'RIGHT', line: 2, text: '  ' },
        { action: 'reply', commentId: 'otro', text: 'x' },
        { action: 'resolve', threadId: 'otro' },
        { action: 'borrar' },
      ].map((body) => run(body).catch((e: Error) => e)),
    );

    // Assert
    expect(refused.every((e) => e instanceof FilesActionError)).toBe(true);
    expect(refused.map((e) => (e as Error).message)).toEqual([
      'el pull request no cambia ese archivo',
      'falta el commit del diff',
      'esa línea no es del diff',
      'esa línea no es del diff',
      'falta el comentario',
      'ese comentario no es de este pull request',
      'esa conversación no es de este pull request',
      'no existe esa acción',
    ]);
    expect(sent()).toHaveLength(1);
  });

  it('replies, resolves or reopens, and marks a file viewed', async () => {
    // Arrange
    const thread = files.threads[0]!;

    // Act
    await run({ action: 'reply', commentId: thread.comments[0]!.id, text: 'Porque sí.' });
    await run({ action: 'resolve', threadId: thread.id });
    const resolved = (await fake.discussion(pr)).threads[0]!.resolved;
    await run({ action: 'resolve', threadId: thread.id, resolved: false });
    await run({ action: 'viewed', path: 'src/a.ts', viewed: true });

    // Assert
    expect((await fake.discussion(pr)).threads[0]!.comments.map((c) => [c.author?.login, c.body])).toEqual([
      ['beto-dev', '¿Por qué x?'],
      ['Oskr814', 'Porque sí.'],
    ]);
    expect(resolved).toBe(true);
    expect((await fake.discussion(pr)).threads[0]!.resolved).toBe(false);
    expect(await fake.viewed!.viewedFiles(pr, OSKR)).toEqual(['src/a.ts']);
  });

  it('starts the pending review with a comment, and adds a reply to the same one', async () => {
    // Act
    await run({ action: 'comment', review: true, path: 'src/a.ts', commitId: head, side: 'RIGHT', line: 5, text: 'uno' });
    await run({ action: 'reply', review: true, commentId: files.threads[0]!.comments[0]!.id, text: 'dos' });

    // Assert
    expect((await mine())?.threads.map((t) => ({ new: t.isNew, said: t.comments.map((c) => c.body) }))).toEqual([
      { new: false, said: ['dos'] },
      { new: true, said: ['uno'] },
    ]);
    expect(sent()).toHaveLength(1);
  });

  it('edits and deletes only what is in the person’s review, and discards it', async () => {
    // Arrange
    await fake.pendingReviews!.addPendingComment(pr, OSKR, { path: 'src/a.ts', lines: { side: 'head', line: 4 } }, 'b');
    const comment = (await mine())!.threads[0]!.comments[0]!.ref.id;

    // Act
    await run({ action: 'pending-edit', commentId: comment, text: 'mejor' });
    const edited = (await mine())!.threads[0]!.comments[0]!.body;
    const other = await run({ action: 'pending-delete', commentId: 'otro' }).catch((e: Error) => e.message);
    await run({ action: 'pending-delete', commentId: comment });
    await run({ action: 'discard' });
    const none = await run({ action: 'discard' }).catch((e: Error) => e.message);

    // Assert
    expect(edited).toBe('mejor');
    expect(other).toBe('ese comentario no está en tu revisión');
    expect(await mine()).toBeNull();
    expect(none).toContain('no tienes');
  });

  it('sends the pending review, and asks ronin for its comments after when told to', async () => {
    // Arrange
    await fake.pendingReviews!.addPendingComment(pr, OSKR, { path: 'src/a.ts', lines: { side: 'head', line: 4 } }, 'b');

    // Act
    const done = await run({ action: 'submit', event: 'REQUEST_CHANGES', text: ' dos cosas ', commitId: head, fixComments: true });

    // Assert
    expect(await reviews()).toEqual([{ by: 'Oskr814', state: 'changes_requested', body: 'dos cosas' }]);
    expect(sent().map((c) => c.body)).toEqual(['¿Por qué x?', 'b']);
    expect(askRonin).toHaveBeenCalledWith(
      'acme/product',
      { prNumber: number, pr: { author: 'ronin[bot]' } },
      'oskr814',
      'adjust',
      '/fix-comments',
      expect.any(Function),
      'ronin-agent',
    );
    expect(done).toEqual({ url: expect.any(String), fix: { id: 'C1' } });
  });

  it('approves with no pending review, and never asks ronin on a PR that is not its own', async () => {
    // Arrange
    fake = new FakeCode();
    await openPr({ by: BETO });

    // Act
    await run({ action: 'submit', event: 'APPROVE', fixComments: true });

    // Assert
    expect(await reviews()).toEqual([{ by: 'Oskr814', state: 'approved', body: '' }]);
    expect(askRonin).not.toHaveBeenCalled();
  });

  it('turns the auto-merge on with an approval, on any PR, and only with one', async () => {
    // Arrange
    fake = new FakeCode();
    await openPr({ by: BETO });

    // Act
    const done = await run({ action: 'submit', event: 'APPROVE', autoMerge: true });
    await run({ action: 'submit', event: 'COMMENT', text: 'nota', autoMerge: true });

    // Assert
    expect(autoMergeDirect).toHaveBeenCalledTimes(1);
    expect(autoMergeDirect).toHaveBeenCalledWith(ENTRY, number, 'oskr814', true, expect.any(Function));
    expect(done).toEqual({ url: expect.any(String), autoMerge: { id: 'AM' } });
  });

  it("refuses what the integration would: approving one's own PR, an empty comment review, an unknown event", async () => {
    // Arrange
    fake = new FakeCode();
    await openPr({ by: OSKR });

    // Act
    const own = await run({ action: 'submit', event: 'APPROVE' }).catch((e: Error) => e.message);
    const empty = await run({ action: 'submit', event: 'COMMENT', text: ' ' }).catch((e: Error) => e.message);
    const unknown = await run({ action: 'submit', event: 'MERGE' }).catch((e: Error) => e.message);
    // Commenting on one's own PR is fine.
    await run({ action: 'submit', event: 'COMMENT', text: 'nota' });

    // Assert
    expect(own).toContain('tu propio pull request');
    expect(empty).toContain('nada para mandar');
    expect(unknown).toContain('falta');
    expect(await reviews()).toEqual([{ by: 'Oskr814', state: 'commented', body: 'nota' }]);
  });

  it('asks a person without an account connected to connect it', async () => {
    // Arrange
    people.clear();

    // Act
    const refused = await run({ action: 'comment', path: 'src/a.ts', commitId: head, subject: 'file', text: 'x' }).catch((e: unknown) => e);

    // Assert
    expect(refused).toBeInstanceOf(IntegrationError);
    expect((refused as IntegrationError).code).toBe('unauthorized');
  });
});

// With the person's pending review as the dashboard keeps it (#504).
describe('runFilesAction with the pending review kept', () => {
  it('sends the review without reading it again', async () => {
    // Arrange
    await fake.pendingReviews!.addPendingComment(pr, OSKR, { path: 'src/a.ts', lines: { side: 'head', line: 4 } }, 'b');
    const pending = await mine();
    const reads = vi.spyOn(fake.pendingReviews!, 'pendingReview');

    // Act
    await kept({ action: 'submit', event: 'COMMENT', text: '', commitId: head }, pending);

    // Assert
    expect(reads).not.toHaveBeenCalled();
    expect(await reviews()).toEqual([{ by: 'Oskr814', state: 'commented', body: '' }]);
  });

  it('edits a comment of a review started elsewhere meanwhile, read again when the one kept had none', async () => {
    // Arrange
    await fake.pendingReviews!.addPendingComment(pr, OSKR, { path: 'src/a.ts', lines: { side: 'head', line: 4 } }, 'b');
    const comment = (await mine())!.threads[0]!.comments[0]!.ref.id;

    // Act
    await kept({ action: 'pending-edit', commentId: comment, text: 'mejor así' }, null);

    // Assert
    expect((await mine())!.threads[0]!.comments[0]!.body).toBe('mejor así');
  });

  it('sends the one there is when the one kept was already sent', async () => {
    // Arrange
    await fake.pendingReviews!.addPendingComment(pr, OSKR, { path: 'src/a.ts', lines: { side: 'head', line: 4 } }, 'b');
    const old = await mine();
    await fake.pendingReviews!.submitPendingReview(pr, OSKR, 'comment', '');

    // Act
    await kept({ action: 'submit', event: 'APPROVE', text: 'listo' }, old);

    // Assert
    expect(await reviews()).toEqual([
      { by: 'Oskr814', state: 'commented', body: '' },
      { by: 'Oskr814', state: 'approved', body: 'listo' },
    ]);
  });
});

// What only some integrations have (#970): without it, the dashboard doesn't break.
describe('runFilesAction without a pending review or viewed files', () => {
  beforeEach(async () => {
    fake = new FakeCode({ capabilities: { pendingReview: false, viewedFiles: false } });
    await openPr({ by: BETO });
  });

  it('sends at once what would have gone into the review, and a review whole', async () => {
    // Act
    await run({ action: 'comment', review: true, path: 'src/a.ts', commitId: head, side: 'RIGHT', line: 5, text: 'uno' });
    await run({ action: 'submit', event: 'APPROVE', text: 'bien' });

    // Assert
    expect(sent().map((c) => c.body)).toEqual(['¿Por qué x?', 'uno']);
    expect(await reviews()).toEqual([{ by: 'Oskr814', state: 'approved', body: 'bien' }]);
  });

  it('refuses to mark a file viewed', async () => {
    // Act
    const refused = await run({ action: 'viewed', path: 'src/a.ts', viewed: true }).catch((e: unknown) => e);

    // Assert
    expect(refused).toBeInstanceOf(FilesActionError);
  });
});
