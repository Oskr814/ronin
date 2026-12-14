import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';

// The person's writes on the PR go by the code contract (#970), and
// closing its issue by the issues contract: the fakes.
const { fakeRepoCode, fakeRepoIssues, issueNumbered, keyedWorkspace, openPr } = await import('./fake-code.js');
const tracker = vi.hoisted(() => ({ repo: null as unknown as import('@platform/integrations/registry/issues-of.js').RepoIssues }));
vi.mock('@platform/integrations/registry/issues-of.js', () => ({ issuesOf: async () => tracker.repo }));
// The GitHub issues of the code, for a workspace on Linear (numbered-issues.ts).
const registry = vi.hoisted(() => ({ resolve: async (_id: string): Promise<unknown> => null }));
vi.mock('@platform/integrations/registry/registry.js', () => ({ connectionRegistry: () => ({ resolve: (id: string) => registry.resolve(id) }) }));
const code = vi.hoisted(() => ({ repo: null as unknown as RepoCode }));
const PERSON = vi.hoisted(() => ({ id: 'u-oskr', login: 'oskr814' }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => code.repo, personIdentity: async () => PERSON }));

const recordOwnApproval = vi.fn();
const sweepOwnApproved = vi.fn();
vi.mock('@domains/develop/auto-merge.js', () => ({ sweepOwnApproved: (...args: unknown[]) => sweepOwnApproved(...args) }));
vi.mock('@platform/state/local-state.js', () => ({ recordOwnApproval: (...args: unknown[]) => recordOwnApproval(...args) }));

// A spec's conversation (#831): the database is there only for those tests.
const DB = { name: 'db' };
const getDb = vi.fn();
const openSessionOf = vi.fn();
const addMessage = vi.fn();
const wakeSpec = vi.fn();
vi.mock('@platform/db/db.js', () => ({ getDb: () => getDb() }));
vi.mock('@domains/spec/store.js', () => ({ openSessionOf: (...args: unknown[]) => openSessionOf(...args) }));
vi.mock('@domains/spec/store-messages.js', () => ({ addMessage: (...args: unknown[]) => addMessage(...args) }));
vi.mock('@domains/spec/lifecycle.js', () => ({ wake: (...args: unknown[]) => wakeSpec(...args) }));
vi.mock('@domains/spec/milestones.js', () => ({ conversationUrl: () => 'https://ronin.example.com/acme/product/issues/912' }));

// What's asked of ronin goes to it as a command (#446, the only way since #831).
const createCommand = vi.fn();
const autoMergeDirect = vi.fn();
vi.mock('@platform/commands/store.js', () => ({ createCommand: (...args: unknown[]) => createCommand(...args) }));
vi.mock('../actions.js', () => ({ autoMergeDirect: (...args: unknown[]) => autoMergeDirect(...args) }));
const askedText = (n = 0) => (createCommand.mock.calls[n]![1] as { args: { text: string } }).args.text;

const { DecisionError, decidable, runDecision } = await import('../decision.js');

const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };
const SESSION = { login: 'oskr814', token: 'gho_user' };
const PATH = 'web/src/Lista.tsx';
import type { Discussion } from '../types.js';

const PR: Discussion = {
  number: 918,
  title: 't',
  body: '',
  author: 'ronin-agent',
  createdAt: '',
  url: '',
  state: 'OPEN',
  isDraft: false,
  comments: [],
  mergeable: 'MERGEABLE',
};
let fake: ReturnType<typeof fakeRepoCode>['fake'];
let issues: ReturnType<typeof fakeRepoIssues>['fake'];
let ISSUE: ExternalRef;
let REF: ExternalRef;
let FILES: { fetchedAt: string; author: string; authorRef?: { id: string; login: string }; headSha: string; baseSha: string; files: never[]; threads: never[] };

const target = (pr: Partial<Discussion> = {}) => ({ prNumber: 918, issueNumber: 912, files: FILES, pr: { ...PR, url: REF.url ?? '', ...pr } });
const run = (body: Record<string, unknown>, pr: Partial<Discussion> = {}) => runDecision(ENTRY, target(pr), SESSION, body, 'ronin-agent');

// What the person has pending, and what they sent.
const pendingNow = () => fake.pendingReviews!.pendingReview(REF, PERSON);
const reviewsSent = async () => (await fake.discussion(REF)).reviews.map((r) => ({ by: r.author?.login, state: r.state, commitSha: r.commitSha }));
const commentsSent = async () => (await fake.discussion(REF)).comments.map((c) => ({ by: c.author?.login, body: c.body }));
const stateOf = async () => (await fake.getChange(REF)).state;
// A pending comment of the person's in Archivos.
const leavePending = (body = 'Ojo con esto') => fake.pendingReviews!.addPendingComment(REF, PERSON, { path: PATH, lines: { side: 'head', line: 1 } }, body);
const KEPT = { threads: [] };

beforeEach(async () => {
  ({ fake, code: code.repo } = fakeRepoCode('acme/product'));
  REF = await openPr(fake, 'acme/product', 918, 'ronin/912/slice-1', { files: { [PATH]: 'const a = 1;\nconst b = 3;\nconst c = 4;\n' } });
  const head = (await fake.getChange(REF)).headSha;
  FILES = { fetchedAt: '', author: 'ronin-agent', headSha: head, baseSha: 'c'.repeat(40), files: [], threads: [] };
  ({ fake: issues, issues: tracker.repo } = fakeRepoIssues('acme/product'));
  ISSUE = issueNumbered(issues, 912, { title: 'Pedidos' });
  recordOwnApproval.mockReset().mockResolvedValue(undefined);
  sweepOwnApproved.mockReset().mockResolvedValue(undefined);
  getDb.mockReset().mockReturnValue(null);
  openSessionOf.mockReset().mockResolvedValue(null);
  addMessage.mockReset().mockResolvedValue(3);
  wakeSpec.mockReset().mockResolvedValue(true);
  createCommand.mockReset().mockResolvedValue({ command: { id: 'C1' }, existing: false });
  autoMergeDirect.mockReset().mockResolvedValue({ id: 'AM' });
});

describe('decidable', () => {
  it("is for every open PR that isn't a draft, whoever opened it", () => {
    expect(decidable(PR)).toBe(true);
    expect(decidable({ ...PR, state: 'MERGED' })).toBe(false);
    expect(decidable({ ...PR, isDraft: true })).toBe(false);
  });

  it('is for the spec ronin wrote even while an older one is still a draft: approving it is the go', () => {
    expect(decidable({ ...PR, isDraft: true, headRefName: 'ronin/912/spec' })).toBe(true);
    expect(decidable({ ...PR, isDraft: true, headRefName: 'ronin/912/slice-1' })).toBe(false);
  });
});

describe('runDecision on a spec ronin wrote', () => {
  const SPEC = { headRefName: 'ronin/912/spec' };

  it('approves it and nothing else: the approval is what starts it, without /auto-merge', async () => {
    // Act
    const done = await run({ decision: 'approve' }, SPEC);

    // Assert
    expect(await reviewsSent()).toEqual([{ by: 'oskr814', state: 'approved', commitSha: FILES.headSha }]);
    expect(await commentsSent()).toEqual([]);
    expect(done).toEqual({ url: expect.any(String) });
    expect(autoMergeDirect).not.toHaveBeenCalled();
  });

  describe('an adjustment goes to its conversation', () => {
    const OPEN = { id: 's1', repo: 'acme/product', issue: '912', item: 'acme/product#912', status: 'idle' };
    beforeEach(() => {
      getDb.mockReturnValue(DB);
      openSessionOf.mockResolvedValue(OPEN);
    });

    it('as a message of the person, and wakes it', async () => {
      const done = await run({ decision: 'adjust', text: 'Suma los clientes sin pedidos' }, SPEC);

      expect(openSessionOf).toHaveBeenCalledWith(DB, 'acme/product', '912');
      expect(addMessage).toHaveBeenCalledWith(DB, OPEN, { author: 'oskr814', text: 'Suma los clientes sin pedidos', status: 'queued' });
      expect(wakeSpec).toHaveBeenCalledWith(DB, OPEN);
      expect(done).toEqual({ url: 'https://ronin.example.com/acme/product/issues/912' });
      expect(await reviewsSent()).toEqual([]);
      expect(await commentsSent()).toEqual([]);
    });

    it('with the comments left in Archivos, which leave GitHub', async () => {
      // Arrange
      await leavePending('Falta el caso vacío');

      // Act
      await run({ decision: 'adjust', text: '' }, SPEC);

      // Assert
      expect(addMessage).toHaveBeenCalledWith(DB, OPEN, { author: 'oskr814', text: `En \`${PATH}\`, línea 1:\nFalta el caso vacío`, status: 'queued' });
      expect(await pendingNow()).toBeNull();
      expect(await reviewsSent()).toEqual([]);
    });

    it('not without a conversation open, nor empty', async () => {
      openSessionOf.mockResolvedValueOnce(null);

      await expect(run({ decision: 'adjust', text: 'Otra sección' }, SPEC)).rejects.toThrow('este spec no tiene una conversación abierta en ronin');
      await expect(run({ decision: 'adjust', text: '' }, SPEC)).rejects.toThrow('escribe qué debería cambiar ronin');
      expect(addMessage).not.toHaveBeenCalled();
    });
  });
});

describe('runDecision', () => {
  it("refuses a draft, and a decision that doesn't exist", async () => {
    await expect(run({ decision: 'approve' }, { isDraft: true })).rejects.toThrow(DecisionError);
    await expect(run({ decision: 'merge' })).rejects.toThrow('no existe esa decisión');
    expect(await reviewsSent()).toEqual([]);
  });

  it('approves and asks ronin for the auto-merge, as the person', async () => {
    // Act
    const done = await run({ decision: 'approve' });

    // Assert
    expect(done).toEqual({ url: expect.any(String), command: { id: 'AM' } });
    expect(await reviewsSent()).toEqual([{ by: 'oskr814', state: 'approved', commitSha: FILES.headSha }]);
    expect(autoMergeDirect).toHaveBeenCalledWith(ENTRY, 918, 'oskr814', true, expect.any(Function));
    expect(await commentsSent()).toEqual([]);
  });

  it("sends the pending comments with the approval, and leaves the auto-merge alone when it's on or can't merge", async () => {
    // Arrange
    await leavePending();

    // Act
    const done = await run({ decision: 'approve' }, { autoMerge: true });
    await run({ decision: 'approve' }, { mergeable: 'CONFLICTING' });

    // Assert
    expect(done).toEqual({ url: expect.any(String) });
    expect(await pendingNow()).toBeNull();
    expect((await fake.discussion(REF)).threads.map((t) => t.comments[0]?.body)).toEqual(['Ojo con esto']);
    expect((await reviewsSent()).map((r) => r.state)).toEqual(['approved', 'approved']);
    expect(autoMergeDirect).not.toHaveBeenCalled();
  });

  it('asks ronin for an adjustment: the review-request flow', async () => {
    expect(await run({ decision: 'adjust', text: ' sin dirección, estimá el envío ' })).toEqual({ command: { id: 'C1' } });
    expect(createCommand).toHaveBeenCalledWith(null, {
      repo: 'acme/product',
      number: 918,
      kind: 'adjust',
      args: { text: 'sin dirección, estimá el envío' },
      requestedBy: 'oskr814',
    });
    expect(await commentsSent()).toEqual([]);
    expect(await reviewsSent()).toEqual([]);
  });

  it('sends the line comments as a review and asks ronin for them with the text, when there are some', async () => {
    // Arrange
    await leavePending();

    // Act
    await run({ decision: 'adjust', text: 'y un test' });
    await leavePending();
    await run({ decision: 'adjust' });

    // Assert
    expect((await reviewsSent()).map((r) => r.state)).toEqual(['commented', 'commented']);
    expect(askedText(0)).toBe('/fix-comments\n\ny un test');
    expect(askedText(1)).toBe('/fix-comments');
  });

  it('refuses an empty adjustment, and one that reads as a command', async () => {
    await expect(run({ decision: 'adjust', text: '  ' })).rejects.toThrow('escribe qué debería cambiar ronin');
    await expect(run({ decision: 'adjust', text: '/auto-merge' })).rejects.toThrow('usa Acciones');
    expect(createCommand).not.toHaveBeenCalled();
  });

  it('answers the questions to ronin, leaving the pending comments of Archivos alone', async () => {
    // Arrange
    await leavePending();

    // Act
    const done = await run({ decision: 'answer', text: 'Respuestas:\n1. ¿Sí?\n   Respuesta: Sí' });

    // Assert
    expect(done).toEqual({ command: { id: 'C1' } });
    expect(createCommand).toHaveBeenCalledWith(null, expect.objectContaining({ kind: 'answer', args: { text: 'Respuestas:\n1. ¿Sí?\n   Respuesta: Sí' } }));
    expect(await pendingNow()).not.toBeNull();
    await expect(run({ decision: 'answer', text: ' ' })).rejects.toThrow('al menos una respuesta');
  });

  it('closes the PR with its reason, dropping the pending review, and the issue only when asked', async () => {
    // Arrange
    await leavePending();

    // Act
    const done = await run({ decision: 'close', text: 'otro enfoque' });

    // Assert
    expect(done).toEqual({ url: REF.url });
    expect(await commentsSent()).toEqual([{ by: 'oskr814', body: 'otro enfoque' }]);
    expect(await pendingNow()).toBeNull();
    expect(await stateOf()).toBe('closed');
    expect((await issues.get(ISSUE)).status).toBe('open');
  });

  it('closes its issue too when asked', async () => {
    // Act
    const done = await run({ decision: 'close', closeIssue: true });

    // Assert
    const issue = await issues.get(ISSUE);
    expect(done).toEqual({ url: REF.url, issueUrl: issue.url });
    expect(issue).toMatchObject({ status: 'closed', closedReason: 'not_planned' });
    expect(await commentsSent()).toEqual([]);
  });

  it("closes the code's GitHub issue in a workspace on Linear", async () => {
    // Arrange
    const workspace = keyedWorkspace('acme/product', code.repo);
    tracker.repo = workspace.linear;
    registry.resolve = workspace.resolve;
    const issue = issueNumbered(workspace.github, 912, { title: 'Pedidos' });

    // Act
    const done = await run({ decision: 'close', closeIssue: true });

    // Assert
    expect(await workspace.github.get(issue)).toMatchObject({ status: 'closed', closedReason: 'not_planned' });
    expect(done).toEqual({ url: REF.url, issueUrl: (await workspace.github.get(issue)).url });
  });

  it('closes nothing when the repo has no issues by number', async () => {
    // Arrange
    const workspace = keyedWorkspace('acme/product', code.repo);
    tracker.repo = workspace.linear;
    code.repo = { ...code.repo, integration: 'gitlab' };

    // Act
    const closing = run({ decision: 'close', text: 'otro enfoque', closeIssue: true });

    // Assert
    await expect(closing).rejects.toBeInstanceOf(DecisionError);
    expect(await stateOf()).toBe('open');
    expect(await commentsSent()).toEqual([]);
  });

  it('approves with a review at once where the integration keeps nothing pending', async () => {
    // Arrange
    ({ fake, code: code.repo } = fakeRepoCode('acme/product', { capabilities: { pendingReview: false } }));
    REF = await openPr(fake, 'acme/product', 918, 'ronin/912/slice-1');

    // Act
    await run({ decision: 'approve' });

    // Assert
    expect((await reviewsSent()).map((r) => r.state)).toEqual(['approved']);
  });
});

// With the person's pending review as the dashboard keeps it (#504).
describe('runDecision with the pending review kept', () => {
  const kept = (pending: typeof KEPT | null, body: Record<string, unknown>) => runDecision(ENTRY, { ...target(), pending }, SESSION, body, 'ronin-agent');

  it('approves with it, without reading it first', async () => {
    // Arrange
    await leavePending();
    const read = vi.spyOn(fake.pendingReviews!, 'pendingReview');

    // Act
    await kept(KEPT, { decision: 'approve' });

    // Assert
    expect(read).not.toHaveBeenCalled();
    expect(await pendingNow()).toBeNull();
    expect((await reviewsSent()).map((r) => r.state)).toEqual(['approved']);
  });

  it('approves again at once, when the one kept was sent on github.com meanwhile', async () => {
    // Act
    const done = await kept(KEPT, { decision: 'approve' });

    // Assert
    expect(done).toEqual({ url: expect.any(String), command: { id: 'AM' } });
    expect((await reviewsSent()).map((r) => r.state)).toEqual(['approved']);
  });

  it('drops the pending review before writing the reason: a stale one is found out first, and it closes without it', async () => {
    // Arrange
    fake.failures.failNext('discardPendingReview', new IntegrationError('not_found', 'ya no está'));

    // Act
    await kept(KEPT, { decision: 'close', text: 'otro enfoque' });

    // Assert
    expect(await commentsSent()).toEqual([{ by: 'oskr814', body: 'otro enfoque' }]);
    expect(await stateOf()).toBe('closed');
  });

  it("doesn't read it for an answer, which never carries it", async () => {
    // Arrange
    const read = vi.spyOn(fake.pendingReviews!, 'pendingReview');

    // Act
    await run({ decision: 'answer', text: 'Sí' });

    // Assert
    expect(read).not.toHaveBeenCalled();
  });
});

describe("runDecision on one's own PR, with ronin working as oneself (#658)", () => {
  // The dev's PR, with the connection's account theirs (personal mode).
  beforeEach(async () => {
    ({ fake, code: code.repo } = fakeRepoCode('acme/product', { actor: { profile: 'personal', identity: PERSON } }));
    REF = await openPr(fake, 'acme/product', 918, 'ronin/912/slice-1', { files: { [PATH]: 'const a = 1;\n' } });
    FILES = { ...FILES, headSha: (await fake.getChange(REF)).headSha, authorRef: PERSON };
  });
  const own = (body: Record<string, unknown>) => runDecision(ENTRY, target({ author: 'oskr814' }), SESSION, body, 'oskr814');

  it('keeps the approval in ronin on the head looked at, and tries the merge, without GitHub approving or a label', async () => {
    const result = await own({ decision: 'approve' });

    expect(result).toEqual({ approvedHere: true });
    expect(await reviewsSent()).toEqual([]);
    expect(recordOwnApproval).toHaveBeenCalledWith(918, { sha: FILES.headSha, by: 'oskr814', at: expect.any(String) });
    expect(sweepOwnApproved).toHaveBeenCalled();
    expect(await commentsSent()).toEqual([]);
  });

  it('sends the pending comments as a plain review', async () => {
    // Arrange
    await leavePending();

    // Act
    await own({ decision: 'approve' });

    // Assert
    expect((await reviewsSent()).map((r) => r.state)).toEqual(['commented']);
    expect(recordOwnApproval).toHaveBeenCalled();
  });

  it("approves on GitHub when ronin is another account: a person's own PR in team mode keeps GitHub's rule", async () => {
    // Arrange
    ({ fake, code: code.repo } = fakeRepoCode('acme/product'));
    REF = await openPr(fake, 'acme/product', 918, 'ronin/912/slice-1');

    // Act
    await own({ decision: 'approve' });

    // Assert

    expect((await reviewsSent()).map((r) => r.state)).toEqual(['approved']);
    expect(recordOwnApproval).not.toHaveBeenCalled();
  });
});

describe('the notes of Archivos (#796)', () => {
  const files = () => ({ ...FILES, files: [{ path: PATH, status: 'modified', additions: 2, deletions: 1 }] });
  const notesRun = (notes: unknown[]) => runDecision(ENTRY, { ...target(), files: files() as never }, SESSION, { decision: 'notes', notes }, 'ronin-agent');
  const NOTES = [
    { kind: 'comment', path: PATH, line: 2, side: 'RIGHT', quote: 'const b = 3;', text: 'Bien.' },
    { kind: 'ask', path: PATH, line: 3, side: 'RIGHT', quote: 'const c = 4;', text: '¿Por qué 4?' },
    { kind: 'change', path: PATH, quote: '', text: 'Que tenga un test.' },
  ];

  it('puts every one in a review of the person, and asks ronin for the questions and changes with their comments', async () => {
    // Act
    await notesRun(NOTES);

    // Assert
    const { threads } = await fake.discussion(REF);
    expect(threads.map((t) => [t.subject, t.line, t.comments[0]?.body])).toEqual([
      ['line', 2, '> const b = 3;\n\nBien.'],
      ['line', 3, '> const c = 4;\n\n**Pregunta para ronin:** ¿Por qué 4?'],
      ['file', null, '**Cambio para ronin:** Que tenga un test.'],
    ]);
    expect((await reviewsSent()).map((r) => r.state)).toEqual(['commented']);
    const asked = askedText();
    const number = (i: number) => /(\d+)$/.exec(threads[i]!.comments[0]!.ref.id)![1];
    expect(asked).toMatch(/^oskr814 dejó en Archivos/);
    expect(asked).toContain(`1. Pregunta · \`${PATH}\` · línea 3 · comentario ${number(1)}\n¿Por qué 4?`);
    expect(asked).toContain(`2. Cambio · \`${PATH}\` · el archivo · comentario ${number(2)}\nQue tenga un test.`);
  });

  it('comments each on the diff where the integration keeps nothing pending', async () => {
    // Arrange
    ({ fake, code: code.repo } = fakeRepoCode('acme/product', { capabilities: { pendingReview: false } }));
    REF = await openPr(fake, 'acme/product', 918, 'ronin/912/slice-1', { files: { [PATH]: 'const a = 1;\nconst b = 3;\nconst c = 4;\n' } });
    FILES = { ...FILES, headSha: (await fake.getChange(REF)).headSha };

    // Act
    await notesRun(NOTES);

    // Assert
    expect((await fake.discussion(REF)).threads).toHaveLength(3);
    expect(await reviewsSent()).toEqual([]);
    expect(askedText()).toContain('1. Pregunta');
  });

  it('leaves ronin out when they are only comments', async () => {
    // Act
    const sent = await notesRun([{ kind: 'comment', path: PATH, line: 2, text: 'Bien.' }]);

    // Assert
    expect(sent).toEqual({ url: expect.any(String) });
    expect(createCommand).not.toHaveBeenCalled();
  });

  it('refuses them on a file the PR does not change, and with a pending review', async () => {
    // Act
    const elsewhere = notesRun([{ kind: 'ask', path: 'otro.ts', text: '¿Y?' }]);
    await expect(elsewhere).rejects.toThrow('el pull request no cambia ese archivo');
    await leavePending();
    const pending = notesRun([{ kind: 'ask', path: PATH, text: '¿Y?' }]);

    // Assert
    await expect(pending).rejects.toThrow('tienes una review pendiente');
    expect((await pendingNow())?.threads).toHaveLength(1);
  });

  it('drops the review it started when one of them is refused', async () => {
    // Arrange
    fake.failures.failNext('addPendingComment', new IntegrationError('invalid', 'line must be part of the diff'));

    // Act
    const sent = notesRun([{ kind: 'ask', path: PATH, line: 99, text: '¿Y?' }, ...NOTES]);

    // Assert
    await expect(sent).rejects.toThrow('line must be part of the diff');
    expect(await pendingNow()).toBeNull();
    expect(await reviewsSent()).toEqual([]);
  });
});
