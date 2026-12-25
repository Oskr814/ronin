import { describe, expect, it } from 'vitest';
import { fakeRepo, openPr, PERSON, threadOn } from '@domains/review/__tests__/code-fake.js';
import { asksInDiscussion } from '../collect.js';
import { parseAsks } from '../read.js';

describe('asksInDiscussion (#1341)', () => {
  it('takes what people wrote, not ronin, a bot, an order or a marker', async () => {
    const repo = fakeRepo();
    const pr = await openPr(repo, 'ronin/12', { author: null });
    await threadOn(repo, pr, 'Lo que vio la review');
    await threadOn(repo, pr, 'Falta el caso vacío', PERSON);
    repo.code.world.comment(pr.ref, 'El botón queda tapado', PERSON);
    repo.code.world.comment(pr.ref, '/preview', PERSON);
    repo.code.world.comment(pr.ref, '@ronin /fix-findings', PERSON);
    repo.code.world.comment(pr.ref, '<!-- marca -->', PERSON);
    repo.code.world.comment(pr.ref, 'Cobertura: 80 %', { id: '9', login: 'cobertura[bot]' });

    const asks = asksInDiscussion(repo.code, await repo.code.discussion(pr.ref));

    expect(asks.map(({ text, where }) => ({ text, where }))).toEqual([
      { text: 'Falta el caso vacío', where: 'src/a.ts:1' },
      { text: 'El botón queda tapado', where: undefined },
    ]);
  });
});

describe('parseAsks (#1341)', () => {
  it('gives one per ask, in order, whatever the agent left out or got wrong', () => {
    const raw = JSON.stringify({
      asks: [
        { n: 3, kind: 'screen', title: ' Se corta ' },
        { n: 1, kind: 'known', title: 'sobra' },
        { n: 4, kind: 'grave', title: 'x' },
        { n: 5, kind: 'code' },
      ],
    });

    const asks = parseAsks(raw, 5);

    expect(asks).toEqual([
      { kind: 'known', title: '' },
      { kind: 'other', title: '' },
      { kind: 'screen', title: 'Se corta' },
      { kind: 'other', title: '' },
      { kind: 'other', title: '' },
    ]);
  });

  it('fails without the list', () => {
    expect(() => parseAsks('{}', 1)).toThrow('asks');
  });
});
