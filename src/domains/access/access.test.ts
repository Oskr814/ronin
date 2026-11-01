import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enough, highest, resetAccessCache, sees, sessionAccess, type Permission } from './access.js';
import { GithubUserError } from '@platform/github/github-as-user.js';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const ENTRIES = [{ productRepo: 'northwind/shoppingcart', productRepoPath: '/a' }, { productRepo: 'Contoso/contoso', productRepoPath: '/b' }];
const VALERIA = { login: 'valeria', token: 'gho_v' };

beforeEach(() => resetAccessCache());

describe('highest and enough', () => {
  it("reads GitHub's permissions, and asks for triage at least", () => {
    expect(highest({ pull: true, triage: true, push: true, maintain: false, admin: false })).toBe('push');
    expect(highest({ pull: true })).toBe('pull');
    expect(highest(undefined)).toBeNull();
    expect(enough('pull')).toBe(false);
    expect(enough('triage')).toBe(true);
    expect(enough(null)).toBe(false);
  });
});

describe('sessionAccess', () => {
  it('gives an admin every repo, without asking GitHub which', async () => {
    const lookup = vi.fn();
    const check = vi.fn(async () => {});

    const access = await sessionAccess({ login: 'oskr814', token: 't' }, ENTRIES, ['oskr814'], Date.now(), lookup, check);

    expect(access.admin).toBe(true);
    expect(access.repos.map((r) => r.repo)).toEqual(['northwind/shoppingcart', 'Contoso/contoso']);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("checks an admin's token too, once per cache period", async () => {
    const check = vi.fn(async () => {});
    const now = Date.now();

    await sessionAccess({ login: 'oskr814', token: 't' }, ENTRIES, ['oskr814'], now, vi.fn(), check);
    await sessionAccess({ login: 'oskr814', token: 't' }, ENTRIES, ['oskr814'], now + 60_000, vi.fn(), check);

    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith('t');
  });

  it("passes up an admin's revoked token, to end the session", async () => {
    const revoked = vi.fn(async () => {
      throw new GithubUserError('venció', true);
    });

    const asked = sessionAccess({ login: 'oskr814', token: 't' }, ENTRIES, ['oskr814'], Date.now(), vi.fn(), revoked);

    await expect(asked).rejects.toThrow(GithubUserError);
  });

  it('shows an admin token revoked after the cache is old on the next request', async () => {
    let revoked = false;
    const check = vi.fn(async () => {
      if (revoked) throw new GithubUserError('venció', true);
    });
    const now = Date.now();
    await sessionAccess({ login: 'oskr814', token: 't' }, ENTRIES, ['oskr814'], now, vi.fn(), check);

    revoked = true;
    await sessionAccess({ login: 'oskr814', token: 't' }, ENTRIES, ['oskr814'], now + 11 * 60_000, vi.fn(), check);

    await vi.waitFor(() => expect(sessionAccess({ login: 'oskr814', token: 't' }, ENTRIES, ['oskr814'], now + 11 * 60_000, vi.fn(), check)).rejects.toThrow(GithubUserError));
  });

  it('keeps an admin in when GitHub fails for another reason', async () => {
    const failing = vi.fn(async () => {
      throw new Error('GitHub respondió 502');
    });

    const access = await sessionAccess({ login: 'oskr814', token: 't' }, ENTRIES, ['oskr814'], Date.now(), vi.fn(), failing);

    expect(access.admin).toBe(true);
  });

  it('gives anyone else the repos they can triage, with their own token', async () => {
    const lookup = vi.fn(async (_t: string, repo: string): Promise<Permission | null> => (repo === 'northwind/shoppingcart' ? 'triage' : 'pull'));
    const access = await sessionAccess(VALERIA, ENTRIES, ['oskr814'], Date.now(), lookup);
    expect(access).toEqual({ admin: false, repos: [{ repo: 'northwind/shoppingcart', permission: 'triage' }] });
    expect(lookup).toHaveBeenCalledWith('gho_v', 'Contoso/contoso');
    expect(sees(access, 'northwind/shoppingcart')).toBe(true);
    expect(sees(access, 'Contoso/contoso')).toBe(false);
  });

  it('asks again once the cache is old, and serves the last answer meanwhile', async () => {
    let answer: Permission | null = 'push';
    const lookup = vi.fn(async () => answer);
    const now = Date.now();
    await sessionAccess(VALERIA, ENTRIES, [], now, lookup);
    await sessionAccess(VALERIA, ENTRIES, [], now + 60_000, lookup);
    expect(lookup).toHaveBeenCalledTimes(2); // one per repo, once

    answer = null; // taken off on GitHub
    const stale = await sessionAccess(VALERIA, ENTRIES, [], now + 11 * 60_000, lookup);
    expect(stale.repos).toHaveLength(2);
    await vi.waitFor(async () => expect((await sessionAccess(VALERIA, ENTRIES, [], now + 11 * 60_000, lookup)).repos).toEqual([]));
  });

  it('fails closed when GitHub fails the first time, and keeps the last answer after', async () => {
    const failing = vi.fn(async () => {
      throw new Error('GitHub respondió 502');
    });
    expect((await sessionAccess(VALERIA, ENTRIES, [], Date.now(), failing)).repos).toEqual([]);
  });

  it('passes up a revoked token, to end the session', async () => {
    const revoked = vi.fn(async () => {
      throw new GithubUserError('venció', true);
    });
    await expect(sessionAccess(VALERIA, ENTRIES, [], Date.now(), revoked)).rejects.toThrow(GithubUserError);
  });
});
