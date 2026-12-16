// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import { githubWebUrl, isGithubUrl } from './github-web.js';
import { SNAPSHOT_KEY, queryClient } from '@apps/dashboard/src/shell/state/store.js';

afterEach(() => queryClient.removeQueries({ queryKey: SNAPSHOT_KEY }));

describe('without a snapshot', () => {
  it('points at github.com', () => {
    expect(githubWebUrl('northwind/shoppingcart/pull/7')).toBe('https://github.com/northwind/shoppingcart/pull/7');
    expect(isGithubUrl('https://github.com/northwind/shoppingcart')).toBe(true);
    expect(isGithubUrl('https://example.com/x')).toBe(false);
  });
});

describe('with the snapshot address', () => {
  const setSnapshot = () => queryClient.setQueryData(SNAPSHOT_KEY, { githubWeb: 'http://127.0.0.1:3961' } as unknown as Snapshot);

  it('points at it', () => {
    setSnapshot();

    expect(githubWebUrl('northwind/shoppingcart/pull/7')).toBe('http://127.0.0.1:3961/northwind/shoppingcart/pull/7');
    expect(isGithubUrl('http://127.0.0.1:3961/northwind/shoppingcart/pull/7')).toBe(true);
    expect(isGithubUrl('https://example.com/x')).toBe(false);
  });

  it('falls back to github.com when the snapshot lacks it', () => {
    queryClient.setQueryData(SNAPSHOT_KEY, {} as unknown as Snapshot);

    expect(githubWebUrl('a/b')).toBe('https://github.com/a/b');
  });
});
