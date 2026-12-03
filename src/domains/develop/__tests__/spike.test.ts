import { describe, it, expect, vi, beforeEach } from 'vitest';

const listOpenUnmanagedIssues = vi.fn();
vi.mock('@platform/github/github.js', () => ({
  listOpenUnmanagedIssues: (...args: unknown[]) => listOpenUnmanagedIssues(...args),
}));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'acme/app' }) }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin' } }));

import { findIssueCommands, findIssuesNeedingSpike } from '../spike.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { createCommand } from '@platform/commands/store.js';

// What's asked from the tablero on an issue (#446) is all there is (#831):
// nothing is read in a GitHub comment.
const db = useTestDb(['commands']);

const ask = (number: number, kind: string, args: Record<string, unknown> = {}, repo = 'acme/app') =>
  createCommand(db(), { repo, number, kind, args, requestedBy: 'persona' });

function issue(number: number) {
  return { number, title: 'Login redirects to 404', updatedAt: new Date().toISOString() };
}

beforeEach(() => {
  listOpenUnmanagedIssues.mockReset().mockResolvedValue([]);
});

describe('findIssuesNeedingSpike', () => {
  it('returns a candidate for a spike asked from the tablero, with its app and instruction', async () => {
    listOpenUnmanagedIssues.mockResolvedValue([issue(500)]);
    await ask(500, 'spike', { app: 'backoffice', text: 'revisa el flujo de checkout' });

    const result = await findIssuesNeedingSpike();

    expect(result).toEqual([
      expect.objectContaining({
        issueNumber: 500,
        appName: 'backoffice',
        instruction: 'revisa el flujo de checkout',
        trigger: [expect.objectContaining({ kind: 'command' })],
      }),
    ]);
  });

  it("doesn't read GitHub at all when nothing was asked", async () => {
    const result = await findIssuesNeedingSpike();

    expect(result).toEqual([]);
    expect(listOpenUnmanagedIssues).not.toHaveBeenCalled();
  });

  it('skips one without an app', async () => {
    listOpenUnmanagedIssues.mockResolvedValue([issue(500)]);
    await ask(500, 'spike');

    const result = await findIssuesNeedingSpike();

    expect(result).toEqual([]);
  });

  it('never takes an issue ronin already manages, nor one of another repo', async () => {
    listOpenUnmanagedIssues.mockResolvedValue([issue(501)]);
    await ask(500, 'spike', { app: 'backoffice' });
    await ask(501, 'spike', { app: 'backoffice' }, 'acme/otro');

    const result = await findIssuesNeedingSpike();

    expect(result).toEqual([]);
  });
});

describe('findIssueCommands', () => {
  it('finds each kind with its arguments, the function count of an exploration too', async () => {
    listOpenUnmanagedIssues.mockResolvedValue([issue(500), issue(501), issue(502)]);
    await ask(500, 'spike', { app: 'backoffice' });
    await ask(501, 'explore', { app: 'backoffice', text: '2' });
    await ask(502, 'prototype', { app: 'webapp', text: 'el modal más ancho' });

    const { spikes, explores, prototypes, specs } = await findIssueCommands();

    expect(spikes.map((s) => s.issueNumber)).toEqual([500]);
    expect(explores).toEqual([expect.objectContaining({ issueNumber: 501, appName: 'backoffice', maxFunctions: 2 })]);
    expect(prototypes).toEqual([expect.objectContaining({ issueNumber: 502, appName: 'webapp', instruction: 'el modal más ancho' })]);
    expect(specs).toEqual([]);
  });

  it('reads only the issues an event names', async () => {
    listOpenUnmanagedIssues.mockResolvedValue([issue(500), issue(501)]);
    await ask(500, 'spike', { app: 'backoffice' });
    await ask(501, 'spike', { app: 'backoffice' });

    const { spikes } = await findIssueCommands([501]);

    expect(spikes.map((s) => s.issueNumber)).toEqual([501]);
  });
});
