import { describe, expect, it } from 'vitest';
import { sameLogin } from './login.js';

describe('sameLogin', () => {
  it("takes a GitHub App's bot as REST, GraphQL and gh write it as one account", () => {
    const written = ['ronin-tienda[bot]', 'ronin-tienda', 'app/ronin-tienda', 'Ronin-Tienda[bot]'];

    const same = written.map((login) => sameLogin(login, 'ronin-tienda[bot]'));

    expect(same).toEqual([true, true, true, true]);
  });

  it('tells apart other accounts, and an empty login from any', () => {
    expect(sameLogin('ronin-tienda-2[bot]', 'ronin-tienda[bot]')).toBe(false);
    expect(sameLogin('ana', 'ronin-tienda[bot]')).toBe(false);
    expect(sameLogin('', '')).toBe(false);
    expect(sameLogin(null, 'ana')).toBe(false);
  });
});
