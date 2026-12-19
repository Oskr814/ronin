// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { escapeHtml, findingsOn, markHtml, marksOf, spanIn } from './mark.js';
import { finding } from './test-findings.js';

// Where a finding is underlined on its line (#1149, part 2), on invented code.

describe('where a finding is underlined', () => {
  it('is its piece of code where the line has it', () => {
    // Act
    const at = spanIn('  return total - discount;', 'total - discount');

    // Assert
    expect(at).toEqual([9, 25]);
  });

  it('is the whole line without its indentation without a piece, or when the line no longer has it', () => {
    // Act
    const without = spanIn('  return total;  ', null);
    const gone = spanIn('  return total;  ', 'total - discount');

    // Assert
    expect(without).toEqual([2, 15]);
    expect(gone).toEqual([2, 15]);
  });

  it('keeps the first of two that overlap', () => {
    // Arrange
    const a = finding({ id: 'a', snippet: 'total - discount' });
    const b = finding({ id: 'b', snippet: 'discount' });
    const c = finding({ id: 'c', snippet: 'return' });

    // Act
    const marks = marksOf('  return total - discount;', [a, b, c]);

    // Assert
    expect(marks.map((m) => [m.finding.id, m.from, m.to])).toEqual([
      ['c', 2, 8],
      ['a', 9, 25],
    ]);
  });
});

describe('the findings on a line', () => {
  const add = { t: 'add' as const, n: 3, text: 'x' };
  const del = { t: 'del' as const, o: 3, text: 'x' };
  const eq = { t: 'eq' as const, o: 3, n: 3, text: 'x' };

  it('puts a new-side one on the new file, an old-side one on the deleted line', () => {
    // Arrange
    const fresh = finding({ id: 'n' });
    const old = finding({ id: 'o', side: 'old' });

    // Act
    const on = [add, del, eq].map((l) => findingsOn([fresh, old], l, 'both').map((f) => f.id));

    // Assert
    expect(on).toEqual([['n'], ['o'], ['n', 'o']]);
  });

  it('side by side, puts each on its own cell of an unchanged line', () => {
    // Arrange
    const fresh = finding({ id: 'n' });
    const old = finding({ id: 'o', side: 'old' });

    // Act
    const left = findingsOn([fresh, old], eq, 'LEFT').map((f) => f.id);
    const right = findingsOn([fresh, old], eq, 'RIGHT').map((f) => f.id);

    // Assert
    expect([left, right]).toEqual([['o'], ['n']]);
  });
});

describe("a line's HTML with its marks", () => {
  it('wraps the piece in one element, closing and opening the colors around it', () => {
    // Arrange
    const text = 'return total - discount;';
    const html = '<span class="hljs-keyword">return</span> total - <span class="hljs-title">discount</span>;';

    // Act
    const out = markHtml(html, marksOf(text, [finding()]));

    // Assert
    expect(out).toBe(
      '<span class="hljs-keyword">return</span> <span class="fx fxk-bug" id="fx-f1" data-fx="f1" tabindex="0">total - <span class="hljs-title">discount</span></span>;',
    );
  });

  it('counts an escaped character as one', () => {
    // Arrange
    const text = 'if (a < b) go();';
    const f = finding({ snippet: 'go()', kind: 'risk', status: 'stale' });

    // Act
    const out = markHtml(escapeHtml(text), marksOf(text, [f]));

    // Assert
    expect(out).toBe('if (a &lt; b) <span class="fx fxk-risk stale" id="fx-f1" data-fx="f1" tabindex="0">go()</span>;');
  });

  it('marks a resolved one as done, and splits a color crossing its start', () => {
    // Arrange
    const text = "const s = 'abc';";
    const html = 'const s = <span class="hljs-string">&#x27;abc&#x27;</span>;';
    const f = finding({ snippet: 'abc', status: 'resolved' });

    // Act
    const out = markHtml(html, marksOf(text, [f]));

    // Assert
    expect(out).toBe(
      'const s = <span class="hljs-string">&#x27;</span><span class="fx fxk-bug done" id="fx-f1" data-fx="f1" tabindex="0"><span class="hljs-string">abc</span></span><span class="hljs-string">&#x27;</span>;',
    );
  });
});
