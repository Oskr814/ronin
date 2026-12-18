import { describe, expect, it } from 'vitest';
import type { ExternalChange } from '@platform/integrations/contract/code.js';
import type { ChangeDiscussion } from '@platform/integrations/contract/code-review.js';
import { prDocOf } from '../pr-doc.js';

const change = {
  number: 12,
  title: 'El total',
  body: '',
  state: 'open',
  draft: false,
  mergeable: true,
  base: 'main',
  branch: 'b',
  url: '',
  createdAt: new Date(0),
} as unknown as ExternalChange;
const review = (body: string, minute: number) => ({
  ref: { connectionId: 'conn-github', kind: 'review', id: `review:${minute}` },
  author: { login: 'review-bot' },
  body,
  state: 'commented',
  at: new Date(Date.UTC(2026, 9, 21, 14, minute)),
});

describe('prDocOf', () => {
  it('leaves out a review that is only an HTML comment, and keeps the words around the marker of another', () => {
    const talk = {
      comments: [],
      threads: [],
      reviews: [review('<!-- review-bot:full-review:abc -->', 0), review('LGTM! 🚀\n<!-- pipeline: https://example.com/job/1 -->', 1)],
    } as unknown as ChangeDiscussion;

    const doc = prDocOf(change, talk, null);

    expect(doc.reviews).toEqual([{ author: 'review-bot', body: 'LGTM! 🚀', state: 'COMMENTED', submittedAt: '2026-10-21T14:01:00.000Z', id: 'review:1' }]);
  });
});
