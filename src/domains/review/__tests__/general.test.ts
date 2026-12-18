import { describe, expect, it, vi } from 'vitest';
import type { ChangeDiscussion } from '@platform/integrations/contract/code-review.js';

vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin' } }));

const { generalComments } = await import('../general.js');

// What fix-findings takes besides the threads (#1080). Invented PR.

const RONIN = { id: '1', login: 'ronin' };
const AUTHOR = { id: '2', login: 'ana-dev' };
const LUIS = { id: '3', login: 'luis-qa' };
const code = { actor: { identity: RONIN } } as never;
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute));
const ref = (id: string) => ({ connectionId: 'c', kind: 'comment' as const, id });
const comment = (id: string, author: typeof RONIN | null, body: string, minute: number) => ({
  ref: ref(id),
  author,
  body,
  createdAt: at(minute),
  url: `u/${id}`,
  reactions: {},
});
const review = (id: string, author: typeof RONIN, body: string, minute: number) => ({
  ref: ref(id),
  author,
  body,
  state: 'commented' as const,
  at: at(minute),
  commitSha: 'abc',
  url: `u/${id}`,
});

describe('generalComments', () => {
  it("keeps someone else's general comments and reviews' text, the oldest first, without markers", () => {
    // Arrange
    const talk: Pick<ChangeDiscussion, 'comments' | 'reviews'> = {
      comments: [
        comment('31', LUIS, 'Falta el changelog.', 2),
        comment('32', RONIN, 'Listo.', 3),
        comment('33', AUTHOR, 'Lo veo.', 4),
        comment('34', LUIS, '/fix-comments', 5),
        comment('35', LUIS, 'Lo pedido desde el tablero', 6),
        comment('36', null, 'Sin autor', 7),
      ],
      reviews: [review('review:5', LUIS, '<!-- bot -->\nRevisa los nombres.', 1), review('review:6', LUIS, '<!-- solo un marcador -->', 8)],
    };

    // Act
    const kept = generalComments(code, talk, { author: AUTHOR, skip: [35] });

    // Assert
    expect(kept).toEqual([
      { kind: 'review-body', id: 'review:5', author: 'luis-qa', body: 'Revisa los nombres.', url: 'u/review:5' },
      { kind: 'issue', id: '31', author: 'luis-qa', body: 'Falta el changelog.', url: 'u/31' },
    ]);
  });

  it('keeps the last ten, each cropped', () => {
    // Arrange
    const talk = { comments: Array.from({ length: 12 }, (_, i) => comment(String(i), LUIS, 'x'.repeat(3_000), i)), reviews: [] };

    // Act
    const kept = generalComments(code, talk, { author: null });

    // Assert
    expect(kept.map((c) => c.id)).toEqual(['2', '3', '4', '5', '6', '7', '8', '9', '10', '11']);
    expect(kept[0]!.body).toMatch(/\[…recortado\]$/);
  });
});
