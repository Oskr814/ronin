import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';

// The issue goes out through the repo's issues integration (#970, repo-issues.ts).
const openRepoIssue = vi.fn(async () => ({ url: 'https://github.com/northwind/shoppingcart/issues/12' }));
vi.mock('@domains/model/repo-issues.js', () => ({ openRepoIssue: (...a: unknown[]) => openRepoIssue(...(a as [])) }));

const { decideProposal, listProposals, ProposalError, saveProposals } = await import('../improve.js');
const { currentInstructions } = await import('@platform/agents/skills.js');

describe.skipIf(!TEST_DATABASE_URL)('improvement_proposals (#739)', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  const inRepo = <T>(_repo: string, fn: () => Promise<T>) => fn();

  it('keeps them open until a person applies or dismisses each', async () => {
    await saveProposals(db, 'northwind/shoppingcart', 'tienda', [
      { kind: 'instruction', target: 'read-request', change: 'Propón primero lo que existe.', why: 'Dos pedidos.', cases: ['P-1', 'P-3'] },
      { kind: 'guideline', target: 'DESIGN.md', change: '- Sin colores fuera de la paleta.', why: 'Tres rechazos.', cases: ['P-1'] },
      { kind: 'ronin', target: 'read-request', change: 'Algo genérico.', why: 'x', cases: [] },
    ]);
    const open = await listProposals(db, ['northwind/shoppingcart']);
    const [ronin, guideline, instruction] = open;

    const added = await decideProposal(db, instruction.id, 'apply', 'ana', inRepo);
    const issue = await decideProposal(db, guideline.id, 'apply', 'ana', inRepo);
    const dropped = await decideProposal(db, ronin.id, 'dismiss', 'ana', inRepo);

    expect(added).toMatchObject({ status: 'applied', result: 'versión 1 de read-request' });
    expect((await currentInstructions(db, 'tienda')).map((i) => i.text)).toEqual(['Propón primero lo que existe.']);
    expect(issue.result).toBe('https://github.com/northwind/shoppingcart/issues/12');
    expect(openRepoIssue).toHaveBeenCalledWith(
      { title: 'Lineamientos: DESIGN.md', body: expect.stringContaining('- Sin colores fuera de la paleta.') },
      `improve:${guideline.id}`,
    );
    expect(dropped.status).toBe('dismissed');
    expect(await listProposals(db, ['northwind/shoppingcart'])).toEqual([]);
    await expect(decideProposal(db, ronin.id, 'apply', 'ana', inRepo)).rejects.toThrow(ProposalError);
  });
});
