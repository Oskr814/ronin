import { describe, expect, it } from 'vitest';
import type { Line } from './diff.js';
import { highlightLines, languageOf, splitLines } from './syntax.js';

describe('the colors of the code in Archivos (#657)', () => {
  it('knows the language by the file, Ruby too, and leaves the rest plain', () => {
    const paths = ['src/a.ts', 'web/B.tsx', 'app/models/user.rb', 'Gemfile', 'db/1.sql', 'ci.yml', 'docs/x.mdx', 'run.py', 'logo.png', 'Makefile'];

    const languages = paths.map(languageOf);

    expect(languages).toEqual(['typescript', 'typescript', 'ruby', 'ruby', 'sql', 'yaml', 'markdown', 'python', null, null]);
  });

  it('closes a span at the end of a line and opens it again on the next', () => {
    const html = 'a <span class="hljs-comment">/* uno\ndos */</span> b';

    const lines = splitLines(html);

    expect(lines).toEqual(['a <span class="hljs-comment">/* uno</span>', '<span class="hljs-comment">dos */</span> b']);
  });

  it('colors each side by its line numbers, an unchanged line by its new one, with the code escaped', () => {
    const lines: Line[] = [
      { t: 'eq', o: 1, n: 1, text: 'class Pedido' },
      { t: 'del', o: 2, text: '  def total = 1' },
      { t: 'add', n: 2, text: '  def total; "<b>" end' },
    ];

    const colors = highlightLines('app/pedido.rb', lines);

    expect([...colors.keys()]).toEqual(['o2', 'n1', 'n2']);
    expect(colors.get('n1')).toContain('<span class="hljs-keyword">class</span>');
    expect(colors.get('n2')).toContain('&lt;b&gt;');
    expect(colors.get('n2')).not.toContain('<b>');
    expect(highlightLines('logo.svg.png', lines).size).toBe(0);
  });
});
