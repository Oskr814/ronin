import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Discussion } from '../types.js';

// Approving, asking for changes and closing go through the item's list
// before they run (#1081): what it doesn't offer is a 409 with the reason.
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@domains/runtime/manifest.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/runtime/manifest.js')>()),
  repoAppPaths: async () => ({}),
}));
const noteClosing = vi.hoisted(() => vi.fn(async () => null));
vi.mock('@domains/portal/close-note.js', () => ({ requestBehind: async () => null, noteClosing, dropCloseNote: vi.fn() }));
const PERSON = vi.hoisted(() => ({ id: 'u-persona', login: 'persona' }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async () => ({ code: { actor: { profile: 'service_account', identity: { id: 'u-ronin' } } } }),
  personIdentity: async () => PERSON,
}));

const ENTRY = { productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp/x' };
const PR: Discussion = {
  number: 27,
  title: '',
  body: '',
  author: 'ronin-agent',
  authorRef: { id: 'u-ronin' },
  createdAt: '',
  url: '',
  state: 'OPEN',
  isDraft: false,
  comments: [],
  headRefName: 'ronin/12/slice-1',
};
const item = vi.hoisted(() => ({ pr: {} as object }));
vi.mock('../service/context.js', () => ({
  itemContext: async () => ({ entry: ENTRY, ref: { kind: 'pr', number: 27 }, gh: undefined, detail: { fetchedAt: '', pr: item.pr } }),
  filesContext: async () => ({ entry: ENTRY, prNumber: 27, files: { files: [], threads: [] } }),
}));
vi.mock('../files.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../files.js')>()), knownPending: async () => null }));
const runDecision = vi.hoisted(() => vi.fn(async () => ({ url: 'ok' })));
vi.mock('../decision.js', () => ({ runDecision }));
const runFilesAction = vi.hoisted(() => vi.fn(async () => ({ url: 'ok' })));
vi.mock('../files-actions.js', () => ({ runFilesAction }));
const settleCards = vi.hoisted(() => vi.fn(async () => []));
vi.mock('@domains/chat/actions/store.js', () => ({ settleCards }));
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => ({}) }));

const { decisionRoutes } = await import('../routes/decision.js');
const { filesRoutes } = await import('../routes/files.js');

const ENV = { session: { login: 'persona', token: 't' }, access: { admin: true, repos: [] }, incoming: {} as never, outgoing: {} as never };
const post = (path: string, given: object) => ({
  path: `/${encodeURIComponent('northwind/shoppingcart#27')}${path}`,
  init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(given) },
});
async function ask(routes: ReturnType<typeof decisionRoutes> | ReturnType<typeof filesRoutes>, path: string, given: object) {
  const { path: at, init } = post(path, given);
  const res = await routes.request(at, init, ENV);

  return { status: res.status, body: (await res.json()) as { error?: string } };
}
const decide = (given: object) => ask(decisionRoutes(), '/decision', given);
const review = (event: string) => ask(filesRoutes(), '/files/actions', { action: 'submit', event, text: '' });

beforeEach(() => {
  item.pr = PR;
  vi.clearAllMocks();
});

describe('the decisions, by the list', () => {
  it('runs the ones the list offers', async () => {
    const approved = await decide({ decision: 'approve' });

    expect(approved.status).toBe(200);
    expect(runDecision).toHaveBeenCalledOnce();
  });

  it("refuses with the reason what it doesn't, before noting anything for the portal", async () => {
    // Arrange
    item.pr = { ...PR, authorRef: PERSON };
    const own = await decide({ decision: 'approve' });
    item.pr = { ...PR, state: 'MERGED' };

    // Act
    const closing = await decide({ decision: 'close', closeIssue: true, text: 'otro enfoque' });

    // Assert
    expect(own).toEqual({ status: 409, body: { error: 'No puedes aprobar tu propio pull request.' } });
    expect(closing).toEqual({ status: 409, body: { error: 'El pull request ya no está abierto.' } });
    expect(noteClosing).not.toHaveBeenCalled();
    expect(runDecision).not.toHaveBeenCalled();
  });

  it('takes a draft out of it and refuses what it already is (#1198)', async () => {
    // Arrange
    item.pr = { ...PR, isDraft: true };

    // Act
    const ready = await decide({ decision: 'ready' });
    const draft = await decide({ decision: 'draft' });

    // Assert
    expect(ready.status).toBe(200);
    expect(draft).toEqual({ status: 409, body: { error: 'El pull request ya es un borrador.' } });
    expect(runDecision).toHaveBeenCalledOnce();
  });

  it('leaves to the merge whether the PR is ready', async () => {
    const asked = await decide({ decision: 'merge' });

    expect(asked.status).toBe(200);
    expect(runDecision).toHaveBeenCalledOnce();
  });

  it("leaves the ones that aren't in the list to their own rules", async () => {
    item.pr = { ...PR, authorRef: PERSON };

    const adjusted = await decide({ decision: 'adjust-line', text: 'Sí', path: 'src/a.ts', subject: 'file' });

    expect(adjusted.status).toBe(200);
  });
});

describe('the review of Archivos, by the list', () => {
  it("sends the verdict on someone else's, and refuses it on one's own, but for a comment", async () => {
    // Arrange
    const others = await review('REQUEST_CHANGES');
    item.pr = { ...PR, authorRef: PERSON };

    // Act
    const own = await review('REQUEST_CHANGES');
    const comment = await review('COMMENT');

    // Assert
    expect(others.status).toBe(200);
    expect(own).toEqual({ status: 409, body: { error: 'No puedes pedir cambios en tu propio pull request.' } });
    expect(comment.status).toBe(200);
  });

  it("leaves done the chat's cards of what the page's buttons did, and only those", async () => {
    // Arrange
    const pages = ['northwind/shoppingcart#27'];

    // Act
    await decide({ decision: 'approve' });
    await review('REQUEST_CHANGES');
    await review('COMMENT');
    item.pr = { ...PR, state: 'MERGED' };
    await decide({ decision: 'close' });

    // Assert
    expect(settleCards.mock.calls).toEqual([
      [{}, 'northwind/shoppingcart', pages, 'approve', 'persona'],
      [{}, 'northwind/shoppingcart', pages, 'request-changes', 'persona'],
    ]);
  });

  it('still reviews a draft, and a spec with a review begun, as its panel does', async () => {
    item.pr = { ...PR, isDraft: true };
    const draft = await review('APPROVE');
    item.pr = { ...PR, headRefName: 'ronin/12/spec' };
    const spec = await review('APPROVE');

    expect([draft.status, spec.status]).toEqual([200, 200]);
    expect(runFilesAction).toHaveBeenCalledTimes(2);
  });
});
