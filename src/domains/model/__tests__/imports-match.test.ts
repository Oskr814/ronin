import { describe, expect, it } from 'vitest';
import { claimsOf, closingRefs, matcherOf, ownerOf } from '../imports/match.js';

// Which issue a pull request is of (#1292): its key in the branch or in a
// line that says what it closes, and only a mention anywhere else.

const REPO = 'northwind/shoppingcart';
const change = (over: Partial<Parameters<typeof claimsOf>[0]> = {}) => ({ title: 'Cambio', body: '', branch: 'ana/cambio', closes: [], ...over });
const claims = (over: Parameters<typeof change>[0], keys = ['PROJ-1', 'PROJ-12', 'PROJ-13']) =>
  claimsOf(
    change(over),
    keys.map((k) => matcherOf(k, REPO)),
  );

describe('claimsOf', () => {
  it.each([
    ['feature/PROJ-12-login', ['PROJ-12']],
    ['proj-12', ['PROJ-12']],
    ['ana_PROJ-12_v2', ['PROJ-12']],
    // Followed by another digit, or in the middle of another key.
    ['feature/PROJ-123', []],
    ['feature/XPROJ-12', []],
  ])('finds the key in the branch %s', (branch, keys) => {
    // Act
    const found = claims({ branch });

    // Assert
    expect(found.filter((c) => c.branch).map((c) => c.key)).toEqual(keys);
  });

  it.each([
    ['Closes PROJ-12', ['PROJ-12']],
    ['fixes: PROJ-12, PROJ-13 and PROJ-1.', ['PROJ-12', 'PROJ-13', 'PROJ-1']],
    ['Cierra el issue PROJ-12 y PROJ-13', ['PROJ-12', 'PROJ-13']],
    ['Resolves [PROJ-12](https://northwind.atlassian.net/browse/PROJ-12)', ['PROJ-12']],
    ['Closes https://linear.app/northwind/issue/PROJ-12/login', ['PROJ-12']],
    // Passing mentions, a denial, a template's comment and code aren't it.
    ['Sigue lo de PROJ-12', []],
    ['Fixes the login that PROJ-12 broke', []],
    ["Doesn't close PROJ-12", []],
    ['<!-- Closes PROJ-12 -->', []],
    ['```\nCloses PROJ-12\n```', []],
  ])('reads what «%s» closes', (body, keys) => {
    // Act
    const found = claims({ body });

    // Assert
    expect(
      found
        .filter((c) => c.closes)
        .map((c) => c.key)
        .sort(),
    ).toEqual([...keys].sort());
  });

  it('gives a key only mentioned as one that says nothing of whose it is', () => {
    // Act
    const found = claims({ title: 'PROJ-12: arreglo', body: 'Relacionado con PROJ-13' });

    // Assert
    expect(found).toEqual([
      { key: 'PROJ-12', branch: false, closes: false },
      { key: 'PROJ-13', branch: false, closes: false },
    ]);
    expect(ownerOf(found)).toBeNull();
  });

  it("reads GitHub's own issues: by what it closes, by «issue-12» in the branch, and never by a loose number", () => {
    // Arrange
    const keys = [`${REPO}#12`, 'northwind/api#12'];

    // Act
    const host = claims({ closes: [`${REPO}#12`] }, keys);
    const text = claims({ body: 'Closes #12' }, keys);
    const other = claims({ body: 'Closes northwind/api#12' }, keys);
    const branch = claims({ branch: 'ronin/issue-12' }, keys);
    const loose = claims({ branch: 'node-12', body: 'Usa #123' }, keys);

    // Assert
    expect(host).toEqual([{ key: `${REPO}#12`, branch: false, closes: true }]);
    expect(text.map((c) => c.key)).toEqual([`${REPO}#12`]);
    expect(other.map((c) => c.key)).toEqual(['northwind/api#12']);
    expect(branch).toEqual([{ key: `${REPO}#12`, branch: true, closes: false }]);
    expect(loose).toEqual([]);
  });

  it('stops at the first word that is not a reference', () => {
    // Act
    const refs = closingRefs('Closes PROJ-1 porque PROJ-2 ya estaba');

    // Assert
    expect(refs).toBe('PROJ-1');
  });
});

describe('ownerOf', () => {
  it('goes with the branch when it closes several, with what it closes when the branch names several, and says when neither tells', () => {
    // Act
    const byBranch = ownerOf(claims({ branch: 'PROJ-12', body: 'Closes PROJ-12, PROJ-13' }));
    const byClosing = ownerOf(claims({ branch: 'PROJ-12-y-PROJ-13', body: 'Closes PROJ-13' }));
    const unsure = ownerOf(claims({ body: 'Closes PROJ-12, PROJ-13' }));

    // Assert
    expect(byBranch).toEqual({ key: 'PROJ-12' });
    expect(byClosing).toEqual({ key: 'PROJ-13' });
    expect(unsure).toBe('several');
  });
});
