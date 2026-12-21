// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { Line } from './diff.js';
import { highlightLines, languageOf, lineHtml, loadLanguage } from './syntax.js';
import { GRAMMARS } from './syntax/languages.js';

const added = (texts: string[]): Line[] => texts.map((text, i) => ({ t: 'add', n: i + 1, text }));

describe('the colors of the code in Archivos (#657)', () => {
  it('knows the language by the file, JSX and C# too, and leaves the rest plain', () => {
    const paths = [
      'src/a.ts',
      'web/B.tsx',
      'web/c.jsx',
      'Api/Pedido.cs',
      'Api/Api.csproj',
      'app/models/user.rb',
      'Gemfile',
      'Dockerfile.dev',
      '.env.local',
      'db/1.sql',
      'ci.yml',
      'docs/x.mdx',
      'run.py',
      'logo.png',
      'LICENSE',
    ];

    const languages = paths.map(languageOf);

    expect(languages).toEqual([
      'typescript',
      'tsx',
      'jsx',
      'csharp',
      'xml',
      'ruby',
      'ruby',
      'dockerfile',
      'dotenv',
      'sql',
      'yaml',
      'mdx',
      'python',
      null,
      null,
    ]);
  });

  it('has a grammar for every language it knows', () => {
    const paths = ['a.ts', 'a.tsx', 'a.cs', 'a.go', 'a.rs', 'a.kt', 'a.php', 'a.swift', 'a.vue', 'a.cshtml', 'a.erb', 'Makefile'];

    const missing = paths.map(languageOf).filter((l) => !l || !GRAMMARS[l]);

    expect(missing).toEqual([]);
  });

  it('leaves the code plain until its grammar is here', () => {
    const lines = added(['using System;']);

    const colors = highlightLines('Api/Ninguno.cs', lines);

    expect(colors.size).toBe(0);
  });

  it('colors each side by its line numbers, an unchanged line by its new one, with the code escaped', async () => {
    const lines: Line[] = [
      { t: 'eq', o: 1, n: 1, text: 'class Pedido' },
      { t: 'del', o: 2, text: '  def total = 1' },
      { t: 'add', n: 2, text: '  def total; "<b>" end' },
    ];
    await loadLanguage('ruby');

    const colors = highlightLines('app/pedido.rb', lines);

    expect([...colors.keys()]).toEqual(['o2', 'n1', 'n2']);
    expect(colors.get('n1')).toContain('<span class="tk-keyword">class</span>');
    expect(colors.get('n2')).toContain('&lt;b&gt;');
    expect(colors.get('n2')).not.toContain('<b>');
    expect(highlightLines('logo.svg.png', lines).size).toBe(0);
  });

  it('colors the tags and attributes of JSX, and the code inside its braces', async () => {
    const lines = added(['export const A = () => (', '  <Card title="Hola" onClick={() => go(1)} />', ');']);
    await loadLanguage('tsx');

    const html = highlightLines('web/A.tsx', lines).get('n2')!;

    expect(html).toContain('<span class="tk-tag">Card</span>');
    expect(html).toContain('<span class="tk-number">title</span>');
    expect(html).toContain('<span class="tk-string">&quot;Hola&quot;</span>');
    expect(html).toContain('<span class="tk-title">go</span>');
    expect(html).toContain('<span class="tk-number">1</span>');
  });

  it('colors C#', async () => {
    const lines = added(['public class Pedido', '{', '    // El total', '    public decimal Total => 10m;', '}']);
    await loadLanguage('csharp');

    const colors = highlightLines('Api/Pedido.cs', lines);

    expect(colors.get('n1')).toContain('<span class="tk-keyword">public</span>');
    expect(colors.get('n1')).toContain('<span class="tk-type">Pedido</span>');
    expect(colors.get('n3')).toContain('tk-comment');
  });

  it('keeps a comment that goes on for lines in its color, each line closing its spans', async () => {
    const lines = added(['/* uno', 'dos */ const a = 1;']);
    await loadLanguage('typescript');

    const colors = highlightLines('src/a.ts', lines);

    expect(colors.get('n1')).toBe('<span class="tk-comment">/* uno</span>');
    expect(colors.get('n2')).toMatch(/^<span class="tk-comment">dos \*\/<\/span>/);
  });

  it('puts the tokens with the same look in one span, and the rest of the code bare', () => {
    const tokens = [
      { content: 'const', color: 'var(--syn-keyword)' },
      { content: ' x ', color: 'var(--syn-ink)' },
      { content: '"a', color: 'var(--syn-string)' },
      { content: 'b"', color: 'var(--syn-string)' },
      { content: 'nota', color: 'var(--syn-comment)', fontStyle: 1 },
    ];

    const html = lineHtml(tokens);

    expect(html).toBe('<span class="tk-keyword">const</span> x <span class="tk-string">&quot;ab&quot;</span><span class="tk-comment tk-i">nota</span>');
  });
});
