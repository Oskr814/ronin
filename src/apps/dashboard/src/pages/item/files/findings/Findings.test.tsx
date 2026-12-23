// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { Item } from '@apps/dashboard/src/pages/item/Item.js';
import { detail, doc, itemRead } from '@apps/dashboard/src/pages/item/test-view.js';
import { chatRefs, setChatRefs } from '@apps/dashboard/src/lib/chat/refs.js';
import { showFinding } from './chat.js';
import { finding } from './test-findings.js';
import type { Finding } from './model.js';

// The findings in Archivos (#1149, part 2): underlined on their code, their
// card, resolving one, n and p, the counts of the tree and a big diff with
// some still to resolve. A server that answers with an invented PR.

const ID = 'northwind/shoppingcart#7';
const HEAD = 'a'.repeat(40);
const COUPON = '@@ -1,3 +1,4 @@\n export function apply(total, discount) {\n-  return total;\n+  if (!discount) return total;\n+  return total - discount;\n }';
// A big diff: more lines than the dashboard opens by itself.
const BIG = `@@ -0,0 +1,450 @@\n${Array.from({ length: 450 }, (_, i) => `+const rate${i + 1} = ${i + 1};`).join('\n')}`;
const FILES = {
  pr: 7,
  author: 'beto-dev',
  headSha: HEAD,
  files: [
    { path: 'src/cart/coupon.ts', status: 'modified', additions: 2, deletions: 1, patch: COUPON },
    { path: 'src/cart/rates.ts', status: 'added', additions: 450, deletions: 0, patch: BIG },
    { path: 'src/cart/tax.ts', status: 'added', additions: 450, deletions: 0, patch: BIG },
  ],
  threads: [],
};
const BUG = finding({ id: 'f1' });
const RISK = finding({
  id: 'f2',
  lineFrom: 2,
  snippet: '!discount',
  kind: 'risk',
  title: 'Cero no aplica',
  text: 'Un descuento de `0` vuelve sin tocar el total.',
});
const RATES = finding({ id: 'f3', path: 'src/cart/rates.ts', lineFrom: 120, snippet: 'rate120', kind: 'decision', lineText: 'const rate120 = 120;' });

let findings: Finding[];
let viewed: string[];
let posted: string[];

beforeEach(() => {
  findings = [BUG, RISK, RATES];
  viewed = [];
  posted = [];
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      const url = String(input);
      if (url.endsWith('/files/findings')) return json({ headSha: HEAD, findings });
      if (/\/files\/findings\/f\d\/(resolve|reopen)$/.test(url)) {
        posted.push(url.split('/findings/')[1]);
        return json({ finding: {} });
      }
      if (url.endsWith('/files/mine')) return json({ viewed, review: null });
      if (url.endsWith('/files/visit')) return json({ since: null, unviewed: [] });
      if (url.endsWith('/commits')) return json({ commits: [], unsent: [], more: false });
      if (url.endsWith('/files')) return json(FILES);
      if (url.endsWith('/changes')) return json({ changes: [], actions: [], owner: null, keepsAt: null });
      if (url.endsWith('/files/questions')) return json({ questions: [] });
      if (url.endsWith('/files/presentation')) return json({ headSha: HEAD, presentation: null });
      if (url.endsWith('/detail')) return json(PR);
      return json({});
    }),
  );
});
afterEach(() => {
  cleanup();
  resetShell();
  setChatRefs(ID, []);
  vi.unstubAllGlobals();
});

const PR = detail({
  ref: { kind: 'pr', number: 7 },
  issue: undefined,
  pr: doc({
    number: 7,
    title: 'Aplicar cupones al total',
    author: 'beto-dev',
    url: 'https://github.com/northwind/shoppingcart/pull/7',
    mergeable: 'MERGEABLE',
    baseRefName: 'main',
    headRefName: 'cupones',
    isDraft: false,
    reviewDecision: '',
    decisions: [],
  }),
});
function show() {
  const read = itemRead({ item: { id: ID, number: 7, kind: 'pr' }, detail: PR, doc: 'files', me: 'carla-dev' });

  return showPage(<Item id={read.id} />, { snap: read.snap, data: read.data }).shell;
}
const mark = (id: string) =>
  waitFor(() => {
    const found = document.getElementById(`fx-${id}`);
    expect(found).toBeTruthy();

    return found!;
  });
const press = (key: string) => fireEvent.keyDown(document.body, { key });

describe('the findings in Archivos (#1149)', () => {
  it('underlines each piece of code in its kind, inside the colors of the line', async () => {
    // Arrange
    show();

    // Act: once the colors are here (the grammar comes on its own).
    await waitFor(() => expect(document.querySelector('.hl .tk-keyword')).toBeTruthy());
    const bug = await mark('f1');
    const risk = await mark('f2');

    // Assert
    expect(bug.textContent).toBe('total - discount');
    expect(bug.className).toBe('fx fxk-bug');
    expect(bug.closest('.hl')).toBeTruthy();
    expect(risk.textContent).toBe('!discount');
    expect(risk.className).toBe('fx fxk-risk');
  });

  it('opens its card on the focus: the kind, where, what, and its place among them', async () => {
    // Arrange
    show();
    const risk = await mark('f2');

    // Act
    fireEvent.focusIn(risk);
    const card = await screen.findByRole('dialog', { name: 'Hallazgo, riesgo' });

    // Assert
    expect(card.querySelector('h2')!.textContent).toBe('Cero no aplica');
    expect([...card.querySelectorAll('.chip')].map((c) => c.textContent)).toEqual(['Riesgo', 'Severidad alta', 'Confianza alta']);
    expect(card.querySelector('.fxp-loc')!.textContent).toBe('src/cart/coupon.ts:2');
    expect(card.querySelector('.fxp-text')!.textContent).toBe('ExplicaciónUn descuento de 0 vuelve sin tocar el total.');
    expect(card.querySelector('.fxp-text code')!.textContent).toBe('0');
    expect(card.querySelector('.fxp-pos')!.textContent).toBe('1/3');
  });

  it('shows what the review suggests with its code, and nothing of it on one from before it was kept', async () => {
    // Arrange
    findings = [BUG, { ...RISK, severity: null, confidence: null, fix: null, fixCode: null }];
    show();
    fireEvent.focusIn(await mark('f1'));
    const card = await screen.findByRole('dialog', { name: 'Hallazgo, error' });
    const suggested = card.querySelector('.fxp-fix')?.textContent;

    // Act
    fireEvent.click(card.querySelector('[aria-label="Hallazgo siguiente"]')!);
    const old = await screen.findByRole('dialog', { name: 'Hallazgo, riesgo' });

    // Assert
    expect(suggested).toBe('SugerenciaLimitar el descuento al total con Math.min.return total - Math.min(discount, total);');
    expect([...old.querySelectorAll('.chip')].map((c) => c.textContent)).toEqual(['Riesgo']);
    expect(old.querySelector('.fxp-fix')).toBeNull();
  });

  it('is a sheet on a phone, with where it is on top and a ✕ that closes it', async () => {
    // Arrange
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('760px'), addEventListener() {}, removeEventListener() {} }));
    show();
    fireEvent.focusIn(await mark('f1'));
    const card = await screen.findByRole('dialog', { name: 'Hallazgo, error' });
    const top = card.querySelector('.fxp-head .fxp-loc')!.textContent;

    // Act
    fireEvent.click(card.querySelector('[aria-label="Cerrar"]')!);

    // Assert
    expect(top).toBe('src/cart/coupon.ts:3');
    expect(card.querySelectorAll('.fxp-loc')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('resolves it with ✓ at once, and says who did it', async () => {
    // Arrange
    show();
    fireEvent.focusIn(await mark('f1'));
    const card = await screen.findByRole('dialog', { name: 'Hallazgo, error' });

    // Act
    fireEvent.click(card.querySelector('[aria-label="Resolver"]')!);

    // Assert
    await waitFor(() => expect(document.getElementById('fx-f1')!.classList.contains('done')).toBe(true));
    expect(screen.getByText('Resuelto por carla-dev.')).toBeTruthy();
    expect(card.querySelector('[aria-label="Volver a abrir"]')).toBeTruthy();
    await waitFor(() => expect(posted).toEqual(['f1/resolve']));
  });

  it('adds it to the chat from its card, with the lines of the diff around it, without resolving it', async () => {
    // Arrange
    show();
    fireEvent.focusIn(await mark('f1'));
    const card = await screen.findByRole('dialog', { name: 'Hallazgo, error' });
    const order = [...card.querySelectorAll('.fxp-acts button')].map((b) => b.getAttribute('aria-label'));

    // Act
    fireEvent.click(card.querySelector('[aria-label="Agregar al chat"]')!);

    // Assert
    expect(order).toEqual(['Hallazgo anterior', 'Hallazgo siguiente', 'Agregar al chat', 'Resolver']);
    expect(chatRefs(ID)).toEqual([
      expect.objectContaining({
        kind: 'finding',
        id: 'f1',
        pr: 7,
        path: 'src/cart/coupon.ts',
        from: 3,
        finding: 'bug',
        snippet: 'total - discount',
        around: ' export function apply(total, discount) {\n-  return total;\n+  if (!discount) return total;\n+  return total - discount;\n }',
      }),
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posted).toEqual([]);
  });

  it('goes to a finding a chip of the chat points at, its card pinned', async () => {
    // Arrange
    show();
    await mark('f1');

    // Act
    act(() => showFinding(ID, 'f2'));

    // Assert
    const card = await screen.findByRole('dialog', { name: 'Hallazgo, riesgo' });
    expect(card.classList.contains('pinned')).toBe(true);
  });

  it('counts on its card only those still to resolve, and a resolved one has no place but goes on to them', async () => {
    // Arrange
    findings = [BUG, { ...RISK, status: 'resolved', resolvedBy: 'ana-dev' }, RATES];
    show();
    fireEvent.focusIn(await mark('f2'));
    const done = await screen.findByRole('dialog', { name: 'Hallazgo, riesgo' });
    const donePos = done.querySelector('.fxp-pos');

    // Act
    fireEvent.click(done.querySelector('[aria-label="Hallazgo siguiente"]')!);

    // Assert
    expect(donePos).toBeNull();
    await waitFor(() => expect(screen.getByRole('dialog').getAttribute('aria-label')).not.toBe('Hallazgo, riesgo'));
    expect(screen.getByRole('dialog').querySelector('.fxp-pos')!.textContent).toMatch(/^[12]\/2$/);
  });

  it('goes with n and p through those still to resolve, its card pinned, and closes it with Escape', async () => {
    // Arrange
    findings = [BUG, RISK, { ...RATES, status: 'resolved', resolvedBy: 'ana-dev' }];
    const shell = show();
    await mark('f1');

    // Act
    press('n');
    const first = await screen.findByRole('dialog');
    const firstKind = first.getAttribute('aria-label');
    press('n');
    await waitFor(() => expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Hallazgo, error'));
    press('n');
    await waitFor(() => expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Hallazgo, riesgo'));
    const pinned = screen.getByRole('dialog').classList.contains('pinned');
    press('Escape');

    // Assert
    expect(firstKind).toBe('Hallazgo, riesgo');
    expect(pinned).toBe(true);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(shell.toast).toHaveBeenCalledWith('De vuelta al primero sin resolver.');
  });

  it('counts those still to resolve on the tree button and on each file of the tree', async () => {
    // Arrange
    findings = [BUG, RISK, RATES, finding({ id: 'f4', path: 'src/cart/tax.ts', kind: 'covered', lineFrom: 1, snippet: 'rate1' })];
    show();

    // Act
    const button = await screen.findByRole('button', { name: 'Mostrar los archivos · 3 hallazgos sin resolver' });
    fireEvent.click(button);
    const coupon = document.querySelector('.ffile[data-path="src/cart/coupon.ts"] .fxc')!;
    const rates = document.querySelector('.ffile[data-path="src/cart/rates.ts"] .fxc')!;

    // Assert
    expect(button.querySelector('.fx-n')!.textContent).toBe('3');
    expect([coupon.textContent, coupon.className, coupon.getAttribute('title')]).toEqual(['2', 'fxc fxk-bug', '2 hallazgos sin resolver']);
    expect([rates.textContent, rates.className]).toEqual(['1', 'fxc fxk-decision']);
    expect(document.querySelector('.ffile[data-path="src/cart/tax.ts"] .fxc')).toBeNull();
  });

  it('opens a big diff with findings still to resolve, and leaves the others folded', async () => {
    // Arrange
    show();

    // Act
    const decision = await mark('f3');
    const tax = document.querySelector('.fcard[data-file="src/cart/tax.ts"]')!;

    // Assert
    expect(decision.closest('.fcard')!.classList.contains('folded')).toBe(false);
    expect(tax.classList.contains('folded')).toBe(true);
    expect(tax.textContent).toContain('Diff grande (450 líneas): abrirlo');
  });

  it('says how many are still to resolve in a file folded as viewed', async () => {
    // Arrange
    viewed = ['src/cart/rates.ts'];
    show();

    // Act
    const folded = await screen.findByText('1 hallazgo sin resolver en este archivo: abrirlo');
    fireEvent.click(folded);

    // Assert
    expect(await mark('f3')).toBeTruthy();
  });
});
