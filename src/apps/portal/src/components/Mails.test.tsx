// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../api.js';
import { Mails } from './Mails.js';

const ME: Me = {
  name: 'Ana Pérez',
  email: 'persona@gmail.com',
  apps: [],
  today: { used: 0, limit: 3, priorityUsed: 0, priorityLimit: 1 },
  mails: { answer: false, updates: false, deployed: true },
  updates: 0,
};
let posted: unknown[] = [];
let fail = false;
beforeEach(() => {
  posted = [];
  fail = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, boolean>;
      posted.push(body);
      if (fail) return new Response(JSON.stringify({ error: 'no' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify({ mails: { ...ME.mails, ...body } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show() {
  const queryClient = new QueryClient();
  queryClient.setQueryData(['me'], ME);
  const View = () => <Mails me={queryClient.getQueryData<Me>(['me'])!} onClose={() => {}} />;
  const r = render(
    <QueryClientProvider client={queryClient}>
      <View />
    </QueryClientProvider>,
  );
  return {
    queryClient,
    rerender: () =>
      r.rerender(
        <QueryClientProvider client={queryClient}>
          <View />
        </QueryClientProvider>,
      ),
  };
}
const sw = (name: RegExp) => screen.getByRole('switch', { name }) as HTMLInputElement;

describe('the emails a person chooses (#461)', () => {
  it('shows the three groups as they are: only the update one on by default', () => {
    show();
    expect(sw(/preguntamos algo/).checked).toBe(false);
    expect(sw(/Novedades de tus pedidos/).checked).toBe(false);
    expect(sw(/sale una actualización/).checked).toBe(true);
  });

  it('saves one switch at a time', async () => {
    const { queryClient } = show();
    fireEvent.click(sw(/Novedades de tus pedidos/));
    await waitFor(() => expect(posted).toEqual([{ updates: true }]));
    await waitFor(() => expect(queryClient.getQueryData<Me>(['me'])?.mails.updates).toBe(true));
  });

  it('goes back and says so when it could not be saved', async () => {
    fail = true;
    const { queryClient, rerender } = show();
    fireEvent.click(sw(/preguntamos algo/));
    await screen.findByRole('alert');
    expect(queryClient.getQueryData<Me>(['me'])?.mails.answer).toBe(false);
    rerender();
    expect(sw(/preguntamos algo/).checked).toBe(false);
  });
});
