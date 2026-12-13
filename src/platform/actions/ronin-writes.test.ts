import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeCode } from '../integrations/fakes/code.js';
import { repoCodeOf } from './testing.js';

const REPO = 'northwind/shoppingcart';
let code: FakeCode;
let mode: 'personal' | 'team' = 'team';
vi.mock('../integrations/registry/code-of.js', () => ({ codeOf: async (repo: string) => repoCodeOf(code, repo) }));
vi.mock('../agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: REPO }) }));
vi.mock('../config/config.js', () => ({
  config: {
    githubLogin: 'dev',
    get mode() {
      return mode;
    },
  },
}));

const { asRonin, commentAsRonin, replyAsRonin } = await import('./ronin-writes.js');

const change = (number: number) => code.changeRef({ repo: REPO }, number);

beforeEach(async () => {
  mode = 'team';
  code = new FakeCode();
  code.world.push({ repo: REPO }, 'main');
  code.world.push({ repo: REPO }, 'feat/x');
  await code.openChange({ project: { repo: REPO }, branch: 'feat/x', base: 'main', title: 'Feat', body: '' });
});

describe('what ronin writes as itself', () => {
  it("signs it only with the dev's account (#503)", () => {
    const team = asRonin('Hecho.');
    mode = 'personal';

    const personal = asRonin('Hecho.');

    expect(team).toBe('Hecho.');
    expect(personal).toBe('Hecho.\n\n---\n🤖 ronin, a pedido de @dev');
  });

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

  it("answers a general comment or a review's own text with a new comment", async () => {
    await replyAsRonin(1, { id: 40, kind: 'issue' }, 'Respuesta');
    await replyAsRonin(1, { id: 41, kind: 'review-body' }, 'Otra');

    const { comments } = await code.discussion(change(1));

    expect(comments.map((c) => c.body)).toEqual(['Respuesta', 'Otra']);
  });

  it('answers a review comment whose thread it cannot find with a new comment', async () => {
    const reply = vi.spyOn(code, 'reply');

    await replyAsRonin(1, { id: 42, kind: 'review' }, 'Sin hilo');

    const { comments } = await code.discussion(change(1));

    expect(reply).not.toHaveBeenCalled();
    expect(comments.map((c) => c.body)).toEqual(['Sin hilo']);
  });
});
