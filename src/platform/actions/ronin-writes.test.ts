import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeCode } from '../integrations/fakes/code.js';
import { FakeIssues } from '../integrations/fakes/issues.js';
import { repoCodeOf, repoIssuesOf } from './testing.js';

const REPO = 'northwind/shoppingcart';
let code: FakeCode;
let issues: FakeIssues;
vi.mock('../integrations/registry/code-of.js', () => ({ codeOf: async (repo: string) => repoCodeOf(code, repo) }));
vi.mock('../integrations/registry/issues-of.js', () => ({ issuesOf: async (repo: string) => repoIssuesOf(issues, repo) }));
vi.mock('../agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: REPO }) }));

const { commentAsRonin, commentOnIssueAsRonin, replyAsRonin } = await import('./ronin-writes.js');

const change = (number: number) => code.changeRef({ repo: REPO }, number);
const DEV = { id: 'u-dev', login: 'dev' };

async function withChange(fake: FakeCode): Promise<FakeCode> {
  fake.world.push({ repo: REPO }, 'main');
  fake.world.push({ repo: REPO }, 'feat/x', { 'src/a.ts': 'a\nb\nc\n' }, { from: 'main' });
  await fake.openChange({ project: { repo: REPO }, branch: 'feat/x', base: 'main', title: 'Feat', body: '' });

  return fake;
}

beforeEach(async () => {
  code = await withChange(new FakeCode());
  issues = new FakeIssues();
});

describe('what ronin writes as itself', () => {
  it('comments on the conversation as the connection, each time a new comment', async () => {
    const first = await commentAsRonin(1, 'Uno');
    await commentAsRonin(1, 'Uno');

    const { comments } = await code.discussion(change(1));

    expect(comments.map((c) => [c.body, c.author])).toEqual([
      ['Uno', code.actor.identity],
      ['Uno', code.actor.identity],
    ]);
    expect(first.url).toContain('/pull/1');
  });

  it("signs it only with the dev's account (#503)", async () => {
    code = await withChange(new FakeCode({ actor: { profile: 'personal', identity: DEV } }));

    await commentAsRonin(1, 'Hecho.');

    const { comments } = await code.discussion(change(1));

    expect(comments.map((c) => c.body)).toEqual(['Hecho.\n\n---\n🤖 ronin, a pedido de @dev']);
  });

  it("answers a general comment or a review's own text with a new comment", async () => {
    await replyAsRonin(1, { id: 40, kind: 'issue' }, 'Respuesta');
    await replyAsRonin(1, { id: 41, kind: 'review-body' }, 'Otra');

    const { comments } = await code.discussion(change(1));

    expect(comments.map((c) => c.body)).toEqual(['Respuesta', 'Otra']);
  });

  it('answers a review comment in its thread, found by its number', async () => {
    const asked = await code.commentAs(change(1), DEV, '¿Y el cero?', { path: 'src/a.ts', lines: { side: 'head', line: 3 } });
    const number = code.commentNumber(asked)!;

    await replyAsRonin(1, { id: number, kind: 'review' }, 'Ya lo chequea.');

    const [thread] = await code.threads(change(1));

    expect(thread!.comments.map((c) => c.body)).toEqual(['¿Y el cero?', 'Ya lo chequea.']);
  });

  it('answers a review comment whose thread it cannot find with a new comment', async () => {
    const reply = vi.spyOn(code, 'reply');

    await replyAsRonin(1, { id: 42, kind: 'review' }, 'Sin hilo');

    const { comments } = await code.discussion(change(1));

    expect(reply).not.toHaveBeenCalled();
    expect(comments.map((c) => c.body)).toEqual(['Sin hilo']);
  });

  it("comments on the repo's issue through its issues integration", async () => {
    const work = await issues.create({ title: 'Bug', body: '', project: { repo: REPO } }, 'k-1');
    const number = Number(work.ref.id);

    await commentOnIssueAsRonin(number, 'Falta información.');

    const comments = await issues.comments(work.ref);

    expect(comments.map((c) => c.body)).toEqual(['Falta información.']);
  });
});
