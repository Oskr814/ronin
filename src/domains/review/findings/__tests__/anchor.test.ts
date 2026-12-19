import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { rowsOf } from '@domains/review/present/diff.js';
import { lineTextIn, place } from '../anchor.js';

const PATCH = '@@ -1,3 +1,4 @@\n const total = 0;\n-if (cupon) aplicar();\n+if (cupon && valido) aplicar();\n+log();\n return total;';
const FILES = [{ path: 'src/cart.ts', status: 'modified', additions: 2, deletions: 1, patch: PATCH }] as ChangedFile[];

describe("a finding's anchor", () => {
  it('reads the text of a line of the diff on either side', () => {
    const text = lineTextIn(FILES);

    const read = [text('src/cart.ts', 'new', 2), text('src/cart.ts', 'old', 2), text('src/cart.ts', 'new', 9), text('src/otro.ts', 'new', 1)];

    expect(read).toEqual(['if (cupon && valido) aplicar();', 'if (cupon) aplicar();', null, null]);
  });

  it('finds its line where it went, the nearest one if it repeats, keeping its height', () => {
    const rows = rowsOf('@@ -1,2 +1,6 @@\n apply();\n+check();\n+apply();\n+total();\n+check();\n+apply();');

    const moved = place({ side: 'new', lineFrom: 4, lineTo: 5, lineText: 'apply();' }, rows);
    const gone = place({ side: 'new', lineFrom: 2, lineTo: 2, lineText: 'w();' }, rows);

    expect(moved).toEqual({ lineFrom: 3, lineTo: 4 });
    expect(gone).toBeNull();
  });

  it('stays on its own number when its line is still there, even if it repeats', () => {
    const rows = rowsOf('@@ -1,3 +1,4 @@\n if (a) {\n+  b();\n }\n }');

    const kept = place({ side: 'new', lineFrom: 3, lineTo: 3, lineText: '}' }, rows);

    expect(kept).toEqual({ lineFrom: 3, lineTo: 3 });
  });

  it("doesn't guess a short line that repeats once it moved", () => {
    const rows = rowsOf('@@ -1,3 +1,5 @@\n if (a) {\n+  b();\n }\n+}\n+x();');

    const short = place({ side: 'new', lineFrom: 2, lineTo: 2, lineText: '}' }, rows);
    const one = place({ side: 'new', lineFrom: 1, lineTo: 1, lineText: 'x();' }, rows);

    expect(short).toBeNull();
    expect(one).toEqual({ lineFrom: 5, lineTo: 5 });
  });
});
