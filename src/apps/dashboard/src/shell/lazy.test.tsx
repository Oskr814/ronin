// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Suspense } from 'react';
import { render, screen } from '@testing-library/react';
import { lazyNamed, reloadOnce } from './lazy.js';

afterEach(() => sessionStorage.clear());

// #504: the pages that don't come with the dashboard.
describe('lazyNamed', () => {
  it('draws the named component once its file is loaded', async () => {
    const Page = lazyNamed(async () => ({ Metrics: ({ title }: { title: string }) => <h1>{title}</h1> }), 'Metrics');

    render(
      <Suspense fallback={<p>cargando</p>}>
        <Page title="Métricas" />
      </Suspense>,
    );

    expect(await screen.findByRole('heading', { name: 'Métricas' })).toBeTruthy();
  });
});

describe('reloadOnce', () => {
  it('reloads onto the new build when a file is gone, and not again within 30 s', () => {
    const reload = vi.fn();

    const first = reloadOnce(reload, 1_000_000);
    const soon = reloadOnce(reload, 1_010_000);
    const later = reloadOnce(reload, 1_040_000);

    expect([first, soon, later]).toEqual([true, false, true]);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
