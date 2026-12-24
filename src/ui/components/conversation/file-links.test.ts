import { describe, expect, it } from 'vitest';
import { fileOfHref, linkFiles } from './file-links.js';

const FILES = ['src/cart/total.ts', 'src/orders/total.ts', 'src/cart/coupon.ts', 'app/(shop)/page.tsx'];

describe('linkFiles', () => {
  it('links a file of the pull request, by its path or by its name when only one has it', () => {
    const text = 'Cambié `src/cart/total.ts` y `coupon.ts:12-20`.';

    const linked = linkFiles(text, FILES);

    expect(linked).toBe('Cambié [`src/cart/total.ts`](#file=src%2Fcart%2Ftotal.ts) y [`coupon.ts:12-20`](#file=src%2Fcart%2Fcoupon.ts:12).');
  });

  it.each([
    ['a file that is not in the pull request', 'Falta `src/cart/tax.ts`.'],
    ['a name that two files have', 'Mira `total.ts`.'],
    ['a block of code', '```\n`coupon.ts`\n```'],
    ['what is already a link', '[`coupon.ts`](https://example.com)'],
  ])('leaves %s as it is', (_, text) => {
    const linked = linkFiles(text, FILES);

    expect(linked).toBe(text);
  });

  it('goes back from the link to the file and its line, whatever its path has', () => {
    const href = /\((#file=[^)]*)\)/.exec(linkFiles('`app/(shop)/page.tsx:3`', FILES))![1]!;

    const place = fileOfHref(href);

    expect(place).toEqual({ path: 'app/(shop)/page.tsx', line: 3 });
  });
});
