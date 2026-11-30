import { describe, expect, it } from 'vitest';
import type { Access } from '../access.js';
import { askedWorkspace, scopeOf, type WorkspaceOption } from '../workspace-scope.js';

const ALL: WorkspaceOption[] = [
  { slug: 'default', name: 'ronin', repos: ['northwind/shoppingcart', 'northwind/backoffice'], aliases: [] },
  { slug: 'contoso', name: 'Contoso', repos: ['contoso/contoso'], aliases: ['tienda'] },
  { slug: 'empty', name: 'Vacío', repos: [], aliases: [] },
];

const access = (...repos: string[]): Access => ({ admin: false, repos: repos.map((repo) => ({ repo, permission: 'push' as const })) });

describe('the workspace the dashboard is in', () => {
  it('narrows the repos to the one asked for, and lists only the workspaces where the person sees something', () => {
    const person = access('northwind/shoppingcart', 'contoso/contoso');

    const { access: scoped, scope } = scopeOf(ALL, person, 'contoso');

    expect(scoped.repos.map((r) => r.repo)).toEqual(['contoso/contoso']);
    expect(scope).toEqual({
      current: 'contoso',
      list: [
        { slug: 'default', name: 'ronin', repos: ['northwind/shoppingcart'], aliases: [] },
        { slug: 'contoso', name: 'Contoso', repos: ['contoso/contoso'], aliases: ['tienda'] },
      ],
    });
  });

  it('finds a workspace by a slug it had before', () => {
    const person = access('northwind/shoppingcart', 'contoso/contoso');

    const { scope } = scopeOf(ALL, person, 'tienda');

    expect(scope.current).toBe('contoso');
  });

  it('goes to the first one when none is asked for, or the asked one is not theirs', () => {
    const person = access('northwind/shoppingcart', 'contoso/contoso');

    const none = scopeOf(ALL, person, null);
    const foreign = scopeOf(ALL, access('contoso/contoso'), 'default');

    expect(none.scope.current).toBe('default');
    expect(none.access.repos.map((r) => r.repo)).toEqual(['northwind/shoppingcart']);
    expect(foreign.scope.current).toBe('contoso');
  });

  it('keeps a repo no workspace has in every one, and narrows nothing without workspaces', () => {
    const person = access('contoso/contoso', 'acme/loose');

    const scoped = scopeOf(ALL, person, 'contoso');
    const bare = scopeOf([], person, 'contoso');

    expect(scoped.access.repos.map((r) => r.repo)).toEqual(['contoso/contoso', 'acme/loose']);
    expect(bare.access).toBe(person);
    expect(bare.scope).toEqual({ current: null, list: [] });
  });

  it('reads the workspace from its cookie, and nothing that is not a slug', () => {
    const asked = (cookie?: string) => askedWorkspace({ headers: cookie === undefined ? {} : { cookie } });

    expect(asked('__Host-ronin_session=abc; ronin_workspace=contoso')).toBe('contoso');
    expect(asked('ronin_workspace=Contoso%20SA')).toBeNull();
    expect(asked()).toBeNull();
  });
});
