// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Item } from '@apps/dashboard/src/pages/item/Item.js';
import { detail, doc, itemRead } from '@apps/dashboard/src/pages/item/test-view.js';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { S } from '../state/store.js';
import { AnswerText } from './AnswerText.js';

// The files ronin names in the chat of a pull request, links to Archivos
// (#1344), next to that page. Invented data.

const ID = 'northwind/shoppingcart#50';
const PATHS = ['src/cart/total.ts', 'src/cart/coupon.ts'];
const patch = '@@ -1,2 +1,3 @@\n const a = 1;\n+const b = 2;\n const c = 3;';
const PR = detail({
  ref: { kind: 'pr', number: 50 },
  issue: undefined,
  pr: doc({ number: 50, title: 'Validar el cupón', author: 'beto-dev', baseRefName: 'main', headRefName: 'cupon', files: PATHS }),
});
const read = itemRead({ item: { id: ID, repo: 'northwind/shoppingcart', number: 50, kind: 'pr' }, detail: PR, doc: 'conversacion', me: 'ana-dev' });

const show = (text: string, files = true) =>
  showPage(
    <>
      <Item id={ID} />
      <AnswerText text={text} repo="northwind/shoppingcart" item={ID} files={files} />
    </>,
    { snap: read.snap, data: read.data },
  );
const link = (name: string) => screen.queryByRole('link', { name });

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const files = PATHS.map((path) => ({ path, status: 'modified', additions: 1, deletions: 0, patch }));
      const body = url.endsWith('/files')
        ? { pr: 50, author: 'beto-dev', headSha: 'def5678', files, threads: [] }
        : url.endsWith('/files/mine')
          ? { viewed: [], review: null }
          : url.endsWith('/detail')
            ? PR
            : {};

      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  S.chat.over = false;
  vi.unstubAllGlobals();
});

describe('the files an answer names', () => {
  it('opens Archivos on the line, out from under a chat that covers the page', async () => {
    // Arrange
    show('El límite está en `coupon.ts:2`.');
    S.chat.over = true;

    // Act
    await act(async () => {
      fireEvent.click(link('coupon.ts:2')!);
    });

    // Assert
    await waitFor(() => expect(document.querySelector('.landed')).not.toBeNull());
    const row = document.querySelector<HTMLElement>('.landed')!;
    expect(row.closest<HTMLElement>('.fcard')?.dataset.file).toBe('src/cart/coupon.ts');
    expect(row.textContent).toContain('const b = 2;');
    expect(S.chat.over).toBe(false);
  });

  it('lands on the file when the diff does not show that line', async () => {
    // Arrange
    show('Lo usa `src/cart/coupon.ts:90`.');

    // Act
    await act(async () => {
      fireEvent.click(link('src/cart/coupon.ts:90')!);
    });

    // Assert
    await waitFor(() => expect(document.querySelector<HTMLElement>('.landed')?.dataset.file).toBe('src/cart/coupon.ts'));
  });

  it('leaves as text a file that is not in the pull request, and what a person writes', () => {
    // Act
    show('Falta `src/cart/tax.ts`.');
    const outside = link('src/cart/tax.ts');
    cleanup();
    show('Mira `coupon.ts`', false);

    // Assert
    expect(outside).toBeNull();
    expect(link('coupon.ts')).toBeNull();
  });
});
