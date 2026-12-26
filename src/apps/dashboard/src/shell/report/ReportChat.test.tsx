// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./capture/capture.js', () => ({ asDataUrl: async () => 'data:image/png;base64,', drawPage: async () => new Blob(['png'], { type: 'image/png' }) }));
const { S, subscribe, queryClient, SNAPSHOT_KEY } = await import('../state/store.js');
const { browserOf, openReport } = await import('./flow.js');
const { privateIn } = await import('./state.js');
const { ReportChat } = await import('./ReportChat.js');

const ISSUE = { number: 1412, title: 'El chat no carga', url: 'https://github.com/Oskr814/ronin/issues/1412', open: true, at: '2026-12-22T12:00:00Z' };
const PROPOSAL = { title: 'El chat dice «no existe»', steps: '1. Abrir un issue', cause: 'Parece que falta la ruta' };
const sent: Array<{ path: string; body: any }> = [];
let answers: Record<string, unknown>;

let leave = () => {};
const scroller = { current: null };
const draw = () => (S.report ? <ReportChat r={S.report} scroller={scroller} /> : <p>el chat</p>);
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const say = async (text: string) => {
  fireEvent.change(document.getElementById('report-text')!, { target: { value: text } });
  fireEvent.click(button('Enviar'));
};

beforeEach(async () => {
  sent.length = 0;
  answers = {
    '/api/report/place': { install: 'Modo personal', version: 'v2026.12.25-6, Linux', account: true },
    '/api/report/similar': { issues: [] },
    '/api/report/proposal': { id: 'p1' },
    '/api/report/proposal/p1': { state: 'done', proposal: PROPOSAL },
    '/api/report/issue': { created: true, number: 1460, url: 'https://github.com/Oskr814/ronin/issues/1460' },
  };
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    sent.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null });

    return new Response(JSON.stringify(answers[path]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  URL.createObjectURL = () => 'blob:shot';
  URL.revokeObjectURL = () => {};
  document.body.innerHTML = '<div id="shell"></div>';
  queryClient.setQueryData(SNAPSHOT_KEY, { repos: ['contoso/pagos'] });
  S.report = null;
  const view = render(draw());
  leave = subscribe(() => act(() => view.rerender(draw())));
  await act(async () => openReport());
});
afterEach(() => {
  leave();
  cleanup();
  vi.unstubAllGlobals();
});

const paths = () => sent.map((s) => s.path);

describe('reporting an error', () => {
  it('completes the issue with the agent, sends it as corrected, and only then offers the screenshot', async () => {
    await say('El chat dice «no existe».');
    const cause = await screen.findByLabelText<HTMLTextAreaElement>(/Causa probable/, {}, { timeout: 3000 });
    expect(cause.value).toBe(PROPOSAL.cause);
    expect(screen.queryByText('Captura con datos inventados')).toBeNull();

    fireEvent.change(cause, { target: { value: '' } });
    fireEvent.click(button('Enviar issue'));
    await screen.findByText('Captura con datos inventados');

    expect(sent.at(-1)!.body.draft).toEqual({ title: PROPOSAL.title, what: 'El chat dice «no existe».', steps: PROPOSAL.steps, cause: '', logs: '' });
    fireEvent.click(button('Sin captura'));
    expect(screen.getByText(/Listo, gracias/)).toBeTruthy();
    fireEvent.click(button('Volver al chat'));
    expect(screen.getByText('el chat')).toBeTruthy();
  });

  it('waits for the person to say it is none of the issues like it', async () => {
    answers['/api/report/similar'] = { issues: [ISSUE] };
    await say('El chat no carga');
    await screen.findByText(ISSUE.title);

    expect(paths()).not.toContain('/api/report/proposal');
    expect(screen.queryByText('Issue nuevo')).toBeNull();
    fireEvent.click(button('Ya está reportado'));

    expect(screen.getByText(/No se envió nada/)).toBeTruthy();
    expect(paths()).not.toContain('/api/report/issue');
  });

  it('asks how it happens when there is no agent', async () => {
    answers['/api/report/proposal'] = { id: null };
    await say('No carga');
    await screen.findByText('¿Cómo se reproduce?');
    await say('1. Abrir contoso/pagos');

    expect(screen.getByLabelText<HTMLTextAreaElement>('Cómo se reproduce').value).toBe('1. Abrir contoso/pagos');
    expect(screen.queryByLabelText(/Causa probable/)).toBeNull();
    expect(screen.getByText(/El issue es público y nombra/).textContent).toContain('contoso/pagos');
  });

  it('changes the card as asked, over what the person corrected', async () => {
    await say('No carga');
    fireEvent.change(await screen.findByLabelText('Título', {}, { timeout: 3000 }), { target: { value: 'Mi título' } });
    answers['/api/report/proposal/p1'] = { state: 'done', proposal: { ...PROPOSAL, title: 'Mi título', steps: '1. En Firefox' } };
    await say('agrega Firefox');
    await screen.findByText('Listo, así queda.', {}, { timeout: 3000 });

    expect(sent.filter((s) => s.path === '/api/report/proposal').at(-1)!.body.change).toMatchObject({ ask: 'agrega Firefox', draft: { title: 'Mi título' } });
    expect(screen.getByLabelText<HTMLTextAreaElement>('Cómo se reproduce').value).toBe('1. En Firefox');
  });

  it('goes to GitHub when the account connected may not create it', async () => {
    const tab = { location: { href: '' }, close: () => {}, opener: null };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as never);
    answers['/api/report/issue'] = { created: false, refused: true, url: 'https://github.com/x', left: [] };
    await say('No carga');
    fireEvent.click(await screen.findByRole('button', { name: 'Enviar issue' }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir GitHub' }));
    await waitFor(() => expect(tab.location.href).toBe('https://github.com/x'));

    expect(open).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/falta enviarlo/)).toBeTruthy();
  });
});

describe('what the page tells of itself', () => {
  it('finds what should not be public', () => {
    expect(privateIn('Falla pagos en 192.168.1.20, avisa persona@gmail.com', ['contoso/pagos'])).toEqual([
      'contoso/pagos',
      '192.168.1.20',
      'persona@gmail.com',
    ]);
    expect(privateIn('Falla en la versión 10.4 de ronin', ['Oskr814/ronin'])).toEqual([]);
  });

  it('knows the browser', () => {
    expect(browserOf('Mozilla/5.0 AppleWebKit/605 Version/27 Safari/605')).toBe('Safari');
    expect(browserOf('Mozilla/5.0 AppleWebKit/537 Chrome/140 Safari/537 Edg/140')).toBe('Edge');
  });
});
