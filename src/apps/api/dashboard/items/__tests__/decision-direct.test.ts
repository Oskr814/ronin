import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { listCommands } from '@platform/commands/store.js';
import type { Discussion } from '../types.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';

// An adjustment in words or the answers to the questions, asked straight to
// ronin (#446): a command, and the PR's run woken now; nothing on GitHub.
// The PR, in the fake code integration (#970).
const { fakeRepoCode, openPr } = await import('./fake-code.js');
const code = vi.hoisted(() => ({ repo: null as unknown as RepoCode }));
const PERSON = vi.hoisted(() => ({ id: 'u-ana', login: 'ana-dev' }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => code.repo, personIdentity: async () => PERSON }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { runDecision } = await import('../decision.js');

const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };
const SESSION = { login: 'ana-dev', token: 'gho_user' };
const FILES = { fetchedAt: '', author: 'ronin-agent', headSha: 'b'.repeat(40), baseSha: 'c'.repeat(40), files: [], threads: [] };
const PR: Discussion = {
  number: 918,
  title: 't',
  body: '',
  author: 'ronin-agent',
  createdAt: '',
  url: '',
  state: 'OPEN',
  isDraft: false,
  labels: [],
  comments: [],
  mergeable: 'MERGEABLE',
  headRefName: 'ronin/912/slice-1',
};
const target = (pr: Partial<Discussion> = {}) => ({ prNumber: 918, issueNumber: 912, files: FILES, pr: { ...PR, ...pr } });

describe.skipIf(!TEST_DATABASE_URL)('deciding a PR straight to ronin', () => {
  let db: Db;
  let drop: () => Promise<void>;
  const wake = vi.fn(async () => {});
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });
  let fake: ReturnType<typeof fakeRepoCode>['fake'];
  let ref: ExternalRef;
  const written = async () => {
    const { comments, reviews } = await fake.discussion(ref);

    return { comments: comments.map((c) => c.body), reviews: reviews.map((r) => r.state) };
  };
  const leavePending = () => fake.pendingReviews!.addPendingComment(ref, PERSON, { path: 'src/total.ts', lines: { side: 'head', line: 1 } }, 'Ojo');

  beforeEach(async () => {
    setDb(db);
    vi.clearAllMocks();
    ({ fake, code: code.repo } = fakeRepoCode('acme/product'));
    ref = await openPr(fake, 'acme/product', 918, 'ronin/912/slice-1', { files: { 'src/total.ts': 'export const total = 0;\n' } });
    await db.deleteFrom('commands').execute();
  });

  it('keeps an adjustment as a command and wakes the PR and its issue, without a comment', async () => {
    const done = await runDecision(ENTRY, target(), SESSION, { decision: 'adjust', text: 'Agregá un test para el total en cero' }, 'ronin-agent', wake);
    expect(done.command).toMatchObject({
      repo: 'acme/product',
      number: 918,
      kind: 'adjust',
      requestedBy: 'ana-dev',
      args: { text: 'Agregá un test para el total en cero' },
      status: 'queued',
    });
    expect(wake).toHaveBeenCalledWith('acme/product', ['pr-918', 'issue-912']);
    expect(await written()).toEqual({ comments: [], reviews: [] });
    const answered = await runDecision(ENTRY, target(), SESSION, { decision: 'answer', text: '1. Sí' }, 'ronin-agent', wake);
    expect(answered.command?.kind).toBe('answer');
    expect((await listCommands(db, 'acme/product', [918])).map((c) => c.kind)).toEqual(['answer', 'adjust']);
  });

  it("asks it the same on a PR a person opened, waking the review's flow, which pushes to that branch", async () => {
    const done = await runDecision(
      ENTRY,
      target({ author: 'ana-dev', headRefName: 'feat/telefono' }),
      SESSION,
      { decision: 'adjust', text: 'Agregá un test para el total en cero' },
      'ronin-agent',
      wake,
    );
    expect(done.command).toMatchObject({ kind: 'adjust', args: { text: 'Agregá un test para el total en cero' } });
    expect(wake).toHaveBeenCalledWith('acme/product', ['pr-918'], ['review']);
  });

  it('asks for a change from a range of Archivos with where it is, leaving the pending review alone (#491)', async () => {
    await leavePending();
    const files = { ...FILES, files: [{ path: 'src/total.ts', status: 'modified' as const, additions: 1, deletions: 0 }] };

    const done = await runDecision(
      ENTRY,
      { ...target(), files },
      SESSION,
      { decision: 'adjust-line', text: 'Que redondee a dos decimales', path: 'src/total.ts', subject: 'line', side: 'RIGHT', line: 14, startLine: 12 },
      'ronin-agent',
      wake,
    );

    expect(done.command).toMatchObject({ kind: 'adjust', args: { text: 'En `src/total.ts`, líneas 12–14:\n\nQue redondee a dos decimales' } });
    expect(await written()).toEqual({ comments: [], reviews: [] });
    expect(await fake.pendingReviews!.pendingReview(ref, PERSON)).not.toBeNull();
    expect(wake).toHaveBeenCalledWith('acme/product', ['pr-918', 'issue-912']);
    await expect(
      runDecision(ENTRY, { ...target(), files }, SESSION, { decision: 'adjust-line', text: 'x', path: 'otro.ts', subject: 'file' }, 'ronin-agent', wake),
    ).rejects.toThrow('el pull request no cambia ese archivo');
  });

  it('sends the line comments from Archivos as a review, and asks ronin for them as a command (#831)', async () => {
    await leavePending();

    await runDecision(ENTRY, target(), SESSION, { decision: 'adjust', text: 'Mirá los comentarios' }, 'ronin-agent', wake);

    expect(await written()).toEqual({ comments: [], reviews: ['commented'] });
    expect((await listCommands(db, 'acme/product', [918])).map((c) => c.args.text)).toEqual(['/fix-comments\n\nMirá los comentarios']);
    expect(wake).toHaveBeenCalledWith('acme/product', ['pr-918', 'issue-912']);
  });
});
