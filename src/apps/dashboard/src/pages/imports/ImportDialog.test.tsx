// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { resetShell, showPage } from '@apps/dashboard/src/test-shell.js';
import { ImportDialog } from './ImportDialog.js';
import type { Review, ReviewPr } from './model.js';

const WEB = 'acme/tienda';
const API = 'acme/api';
const pr = (number: number, over: Partial<ReviewPr> = {}): ReviewPr => ({
  repo: WEB,
  number,
  title: `Cambio ${number}`,
  url: `https://github.com/${WEB}/pull/${number}`,
  branch: `rama-${number}`,
  author: 'ana',
  state: 'merged',
  why: 'branch',
  picked: true,
  others: [],
  unsure: false,
  ...over,
});
const issue = (n: number, over: Partial<Review['issues'][number]> = {}) => ({
  id: `i${n}`,
  key: `ENG-${n}`,
  title: `Paso ${n}`,
  url: '',
  state: 'En curso',
  open: true,
  done: false,
  inRonin: false,
  repo: WEB,
  prs: [] as ReviewPr[],
  ...over,
});
const both = { why: 'closes' as const, picked: false, unsure: true };
const REVIEW: Review = {
  issues: [
    issue(1, { prs: [pr(11), pr(12, { ...both, others: ['ENG-2'] })] }),
    issue(2, { prs: [pr(12, { ...both, others: ['ENG-1'] }), pr(13, { why: 'mention', picked: false })] }),
  ],
  repos: [WEB],
  cut: null,
};

function open(review: Review = REVIEW, reply: { status: number; body: unknown } = { status: 200, body: { issues: 2, prs: 2, failed: [] } }) {
  const sent: unknown[] = [];
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (init?.method === 'POST') {
      sent.push(JSON.parse(String(init.body)));
      return json(reply.body, reply.status);
    }
    asked.push(String(input instanceof Request ? input.url : input));
    return json(review);
  });
  const onClose = vi.fn();
  const onDone = vi.fn();
  showPage(<ImportDialog what={{ item: 'project:4', name: 'Pagos', repo: WEB, tracker: 'Linear' }} onClose={onClose} onDone={onDone} />);

  return { sent, asked, onClose, onDone };
}
const box = (row: number, text: RegExp) =>
  [...document.querySelectorAll('.imp-t tbody tr')[row]!.querySelectorAll('label')].find((l) => text.test(l.textContent ?? ''))!.querySelector('input')!;
const submit = () => screen.getByRole('button', { name: 'Importar' });

afterEach(() => {
  cleanup();
  resetShell();
  vi.unstubAllGlobals();
});

// The review before importing (#1292).
describe('ImportDialog', () => {
  it('marks what the rules found, leaves a mention unmarked, and says which one is of several issues', async () => {
    // Act
    open();
    await screen.findByText('Paso 1');

    // Assert
    expect([box(0, /#11/).checked, box(0, /#12/).checked, box(1, /#13/).checked]).toEqual([true, false, false]);
    expect(document.querySelectorAll('.imp-t tr.odd')).toHaveLength(2);
    expect(document.querySelector('.kbd-hint')?.textContent).toBe('2 issues y 1 pull request, 1 por decidir');
  });

  it('a pull request marked in one issue leaves the other, and what is sent is what the person left', async () => {
    // Arrange
    const { sent, onDone, onClose } = open();
    await screen.findByText('Paso 1');

    // Act
    fireEvent.click(box(0, /#12/));
    fireEvent.click(box(1, /#12/));
    const first = box(0, /#12/).checked;
    fireEvent.click(submit());
    await waitFor(() => expect(onDone).toHaveBeenCalled());

    // Assert
    expect(first).toBe(false);
    expect(document.querySelectorAll('.imp-t tr.odd')).toHaveLength(0);
    expect(sent).toEqual([
      {
        item: 'project:4',
        prs: true,
        issues: [
          { id: 'i1', repo: WEB, prs: [11] },
          { id: 'i2', repo: WEB, prs: [12] },
        ],
      },
    ]);
    expect(onClose).toHaveBeenCalled();
  });

  it('without looking for pull requests, asks again for the issues alone', async () => {
    // Arrange
    const { asked } = open();
    await screen.findByText('Paso 1');

    // Act
    fireEvent.click(screen.getByRole('checkbox', { name: /Buscar sus/ }));
    await waitFor(() => expect(asked).toHaveLength(2));

    // Assert
    expect(asked[0]).toContain('prs=1');
    expect(asked[1]).toContain('prs=0');
  });

  it('with several repositories, the one chosen goes to the issues without a pull request, and not to the others', async () => {
    // Arrange
    const { sent, onDone } = open({ ...REVIEW, issues: [issue(1, { prs: [pr(11)] }), issue(2)], repos: [WEB, API] });
    await screen.findByText('Paso 1');

    // Act
    fireEvent.change(screen.getByLabelText(/^Repositorio de lo que no tiene/), { target: { value: API } });
    fireEvent.click(submit());
    await waitFor(() => expect(onDone).toHaveBeenCalled());

    // Assert
    expect((sent[0] as { issues: unknown[] }).issues).toEqual([
      { id: 'i1', repo: WEB, prs: [11] },
      { id: 'i2', repo: API, prs: [] },
    ]);
  });

  it('keeps the review open with the reason when it cannot be imported', async () => {
    // Arrange
    const { onClose } = open(REVIEW, { status: 409, body: { error: 'Vuelve a revisar la importación.' } });
    await screen.findByText('Paso 1');

    // Act
    fireEvent.click(submit());

    // Assert
    expect((await screen.findByRole('alert')).textContent).toContain('Vuelve a revisar la importación.');
    expect(onClose).not.toHaveBeenCalled();
  });
});
