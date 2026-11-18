// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { latestOfEach } from './Commands.js';

const cmd = (id: string, kind: string, number = 42): ItemCommand => ({
  id,
  repo: 'acme/tienda',
  number,
  workId: null,
  kind,
  args: {},
  requestedBy: 'ana-dev',
  status: 'done',
  messages: [],
  runId: null,
  error: null,
  createdAt: '',
  startedAt: null,
  finishedAt: null,
});

describe('latestOfEach', () => {
  it("keeps, newest first, one row for each thing asked of a PR: a preview's latest, whatever the app or step", () => {
    const list = [cmd('5', 'preview'), cmd('4', 'preview-stop'), cmd('3', 'preview'), cmd('2', 'adjust'), cmd('1', 'adjust'), cmd('0', 'preview', 43)];
    expect(latestOfEach(list).map((c) => c.id)).toEqual(['5', '2', '0']);
  });

  it('counts turning the auto-merge on and off as the same thing', () => {
    expect(latestOfEach([cmd('2', 'auto-merge-off'), cmd('1', 'auto-merge-on')]).map((c) => c.id)).toEqual(['2']);
  });
});
