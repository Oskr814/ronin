import { describe, it, expect, vi, beforeEach } from 'vitest';

// The open issues ronin isn't carrying, of the ones asked about.
const unmanaged = vi.fn<() => number[]>();
const openUnmanagedIssues = vi.fn(async (numbers: number[]) => new Set(numbers.filter((n) => unmanaged().includes(n))));
vi.mock('@domains/model/repo-issues.js', () => ({ openUnmanagedIssues: (numbers: number[]) => openUnmanagedIssues(numbers) }));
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

beforeEach(() => {
  unmanaged.mockReset().mockReturnValue([]);
  openUnmanagedIssues.mockClear();
});

describe('findIssuesNeedingSpike', () => {
  it('returns a candidate for a spike asked from the tablero, with its app and instruction', async () => {
    unmanaged.mockReturnValue([500]);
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
    expect(openUnmanagedIssues).not.toHaveBeenCalled();
  });

  it("takes one without an app, and doesn't read its instruction as one", async () => {
    unmanaged.mockReturnValue([500, 501]);
    await ask(500, 'spike');
    await ask(501, 'spike', { text: 'cómo se calcula el total' });

    const result = await findIssuesNeedingSpike();

    expect(result.map((c) => [c.issueNumber, c.appName, c.instruction])).toEqual([
      [500, undefined, undefined],
      [501, undefined, 'cómo se calcula el total'],
    ]);
  });

  it('never takes an issue ronin already manages, nor one of another repo', async () => {
    unmanaged.mockReturnValue([501]);
    await ask(500, 'spike', { app: 'backoffice' });
    await ask(501, 'spike', { app: 'backoffice' }, 'acme/otro');

    const result = await findIssuesNeedingSpike();

    expect(result).toEqual([]);
  });
});

describe('findIssueCommands', () => {
  it('finds each kind with its arguments, the function count of an exploration too', async () => {
    unmanaged.mockReturnValue([500, 501, 502]);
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
    unmanaged.mockReturnValue([500, 501]);
    await ask(500, 'spike', { app: 'backoffice' });
    await ask(501, 'spike', { app: 'backoffice' });

    const { spikes } = await findIssueCommands([501]);

    expect(spikes.map((s) => s.issueNumber)).toEqual([501]);
  });
});
