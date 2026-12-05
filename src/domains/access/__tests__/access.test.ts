import { describe, expect, it } from 'vitest';
import { sees } from '../access.js';

describe('sees', () => {
  it('says whether the session sees the repo', () => {
    const access = { admin: false, repos: [{ repo: 'northwind/shoppingcart', role: 'todo' as const }] };

    const seen = [sees(access, 'northwind/shoppingcart'), sees(access, 'Contoso/contoso')];

    expect(seen).toEqual([true, false]);
  });
});
