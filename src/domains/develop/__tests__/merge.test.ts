import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRepo, type FakeRepo } from '@domains/model/__tests__/fake-repo.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';

// Merging a pull request as the person who asks for it (#1081), against the
// fake of the code integration.

const REPO = 'northwind/shoppingcart';
const ANA = { id: '7', login: 'ana' };
const BETO = { id: '8', login: 'beto' };

const state = vi.hoisted(() => ({
  repo: null as unknown,
  own: {} as Record<string, { sha: string; by: string; at: string }>,
  reviewed: {} as Record<string, string>,
  active: { productRepo: 'northwind/shoppingcart', worktreeBaseRef: 'origin/main', mergeAsAdmin: false },
}));
const forgetOwnApproval = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => state.repo }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => state.active }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin' } }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => null }));
vi.mock('@platform/integrations/github/quota.js', () => ({ recordActionsExhausted: vi.fn() }));
vi.mock('@platform/state/local-state.js', () => ({
  getInternalReviews: async () => ({ reviewed: state.reviewed, failed: {}, seeded: true }),
  getOwnApprovals: async () => state.own,
  approvedHere: (own: typeof state.own, pr: { number: number; headRefOid: string }) => own[pr.number]?.sha === pr.headRefOid,
  forgetOwnApproval,
}));

const { mergeAsPerson } = await import('../merge.js');

let repo: FakeRepo;
let pr: ExternalRef;
const headOf = async (ref: ExternalRef) => (await repo.code.getChange(ref)).headSha;
const stateOf = async (ref: ExternalRef) => (await repo.code.getChange(ref)).state;
const refused = async (sha?: string) =>
  mergeAsPerson(10, ANA, sha ?? (await headOf(pr))).then(
    () => null,
    (error: Error & { status?: number }) => ({ status: error.status, message: error.message }),
  );

// An approved pull request with its checks passed.
beforeEach(async () => {
  repo = fakeRepo(REPO);
  state.repo = repo;
  state.own = {};
  state.reviewed = {};
  state.active.mergeAsAdmin = false;
  forgetOwnApproval.mockClear();
  repo.code.world.requireApprovals(repo.project, 'main', 1);
  pr = await repo.open({ branch: 'feat/total', number: 10 });
  repo.code.world.setCheck(pr, 'CI', 'success');
  repo.code.world.approve(pr, BETO);
});

describe('mergeAsPerson', () => {
  it('merges it with their account, and moves what was stacked on it', async () => {
    // Arrange
    const above = await repo.open({ branch: 'feat/total-2', base: 'feat/total', number: 11 });

    // Act
    await mergeAsPerson(10, ANA, await headOf(pr));

    // Assert
    expect(repo.code.world.mergedBy(pr)).toEqual(ANA);
    expect((await repo.code.getChange(above)).base).toBe('main');
  });

  it('refuses with what is missing: the checks, the approval, the conflicts', async () => {
    // Act
    repo.code.world.setCheck(pr, 'CI', 'pending');
    const running = await refused();
    repo.code.world.setCheck(pr, 'CI', 'success');
    repo.code.world.requestChanges(pr, BETO, 'Falta un caso');
    const changes = await refused();
    repo.code.world.setMergeable(pr, false);
    const conflicting = await refused();

    // Assert
    expect(running).toEqual({ status: 409, message: 'Todavía no se puede mergear. Falta: que terminen los checks.' });
    expect(changes?.message).toContain('los cambios pedidos');
    expect(conflicting).toEqual({ status: 409, message: 'El pull request tiene conflictos con main.' });
    expect(await stateOf(pr)).toBe('open');
  });

  it("refuses a head they didn't see, and one that is no longer open", async () => {
    // Arrange
    const seen = await headOf(pr);
    repo.code.world.push(repo.project, 'feat/total', { 'b.ts': 'otro' });

    // Act
    const moved = await refused(seen);
    await repo.code.closeChange(pr, null);
    const closed = await refused();

    // Assert
    expect(moved).toEqual({ status: 409, message: 'El pull request tiene commits nuevos. Revísalos antes de mergear.' });
    expect(closed).toEqual({ status: 409, message: 'El pull request ya no está abierto.' });
  });

  it('asks for an approval where the base has no rule about reviews, and counts the one it has', async () => {
    // Arrange
    repo.code.world.requireApprovals(repo.project, 'main', 0);
    const bare = await repo.open({ branch: 'feat/envios', number: 12 });
    repo.code.world.setCheck(bare, 'CI', 'success');

    // Act
    const without = await mergeAsPerson(12, ANA, await headOf(bare)).catch((error: Error) => error.message);
    await mergeAsPerson(10, ANA, await headOf(pr));

    // Assert
    expect(without).toContain('una aprobación');
    expect(await stateOf(bare)).toBe('open');
    expect(await stateOf(pr)).toBe('merged');
  });

  it("waits for the internal review of ronin's own", async () => {
    // Arrange
    const slice = await repo.open({ branch: 'ronin/5/slice-1', number: 20 });
    repo.code.world.setCheck(slice, 'CI', 'success');
    repo.code.world.approve(slice, BETO);
    const head = await headOf(slice);

    // Act
    const before = await mergeAsPerson(20, ANA, head).catch((error: Error) => error.message);
    state.reviewed = { 20: head };
    await mergeAsPerson(20, ANA, head);

    // Assert
    expect(before).toContain('la review interna de ronin');
    expect(await stateOf(slice)).toBe('merged');
  });

  it("skips the base's rules on an approval given in ronin only with the connection's account (#658)", async () => {
    // Arrange
    const own = await repo.open({ branch: 'feat/propio', number: 30 });
    repo.code.world.setCheck(own, 'CI', 'success');
    const head = await headOf(own);
    state.own = { 30: { sha: head, by: 'ana', at: '' } };

    // Act
    const blocked = await mergeAsPerson(30, ANA, head).catch((error: Error) => error.message);
    state.active.mergeAsAdmin = true;
    await mergeAsPerson(30, ANA, head);

    // Assert
    expect(blocked).toContain('las reglas de la rama main');
    expect(repo.code.world.mergedBy(own)).toEqual(repo.code.actor.identity);
    expect(forgetOwnApproval).toHaveBeenCalledOnce();
  });

  it('counts as done once merged, even if what was stacked on it could not be moved', async () => {
    vi.spyOn(repo.code, 'updateChange').mockRejectedValue(new Error('boom'));
    await repo.open({ branch: 'feat/total-2', base: 'feat/total', number: 11 });

    await mergeAsPerson(10, ANA, await headOf(pr));

    expect(await stateOf(pr)).toBe('merged');
  });
});
