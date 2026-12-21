import { useEffect, useReducer } from 'react';
import type { HighlighterCore } from 'shiki/core';
import type { Line } from './diff.js';
import { escapeHtml } from './findings/mark.js';
import { GRAMMARS, languageOf } from './syntax/languages.js';
import { colorClass, THEME } from './syntax/theme.js';

export { languageOf } from './syntax/languages.js';

// The colors of a diff's code (#657), in Archivos only. Shiki colors
// it with VS Code's grammars (JSX and C# too), each one asked for the first
// time a file in its language is shown (syntax/languages.ts). Until it's
// there, and for a file in no language of the list, the code goes plain.

// A line longer than this goes plain: a minified file would take long.
const MAX_LINE = 2000;

let highlighter: Promise<HighlighterCore> | null = null;
const ready = new Set<string>();
const loading = new Map<string, Promise<void>>();

// Shiki itself comes with the first grammar, not before: Archivos goes in
// what opens the dashboard (components/Item/Tab.tsx), but Shiki doesn't.
const highlighterOnce = () =>
  (highlighter ??= Promise.all([import('shiki/core'), import('shiki/engine/javascript')]).then(([core, engine]) =>
    core.createHighlighterCore({ themes: [THEME], langs: [], engine: engine.createJavaScriptRegexEngine({ forgiving: true }) }),
  ));

let loaded: HighlighterCore | null = null;

// Brings a language's grammar, once; a grammar that doesn't arrive (a
// deploy since the page loaded removed it) leaves its code plain.
export function loadLanguage(language: string): Promise<void> {
  if (ready.has(language)) return Promise.resolve();

  let load = loading.get(language);
  if (!load) {
    load = (async () => {
      const [h, grammar] = await Promise.all([highlighterOnce(), GRAMMARS[language]!()]);
      await h.loadLanguage(...grammar.default);
      loaded = h;
      ready.add(language);
    })();
    load.catch(() => loading.delete(language));
    loading.set(language, load);
  }

  return load;
}

// Whether a file's code can be colored now; when its grammar arrives, the
// component draws again.
export function useSyntax(path: string): boolean {
  const language = languageOf(path);
  const [, drawAgain] = useReducer((n: number) => n + 1, 0);
  const now = Boolean(language && ready.has(language));
  useEffect(() => {
    if (!language || ready.has(language)) return;

    let live = true;
    loadLanguage(language).then(
      () => live && drawAgain(),
      () => {},
    );

    return () => {
      live = false;
    };
  }, [language]);

  return now;
}

// Each side's lines, colored as one piece of code (a string or a comment
// that goes on for lines keeps its color). By side and number: `o12` for
// the old file's line 12, `n12` for the new one's. An unchanged line is in
// both, and goes by its new number. Empty for a file without colors, or
// whose grammar hasn't arrived. The HTML is the code escaped, in spans that
// only carry a class (`tk-<color>`, syntax/theme.ts).
export function highlightLines(path: string, lines: Line[]): Map<string, string> {
  const language = languageOf(path);
  const out = new Map<string, string>();
  if (!language || !ready.has(language) || !loaded) return out;

  const sides: Array<[string, Line[]]> = [
    ['o', lines.filter((l) => l.t === 'del')],
    ['n', lines.filter((l) => l.t !== 'del')],
  ];
  for (const [side, of] of sides) {
    if (!of.length) continue;

    const tokens = loaded.codeToTokensBase(of.map((l) => l.text).join('\n'), {
      lang: language,
      theme: THEME.name!,
      tokenizeMaxLineLength: MAX_LINE,
    });
    of.forEach((l, i) => out.set(`${side}${side === 'o' ? l.o : l.n}`, lineHtml(tokens[i] ?? [])));
  }

  return out;
}

type Token = { content: string; color?: string; fontStyle?: number };

// A line's tokens as HTML: the ones with the same look in one span.
export function lineHtml(tokens: Token[]): string {
  let html = '';
  let open: string | null = null;
  for (const t of tokens) {
    const classes = [colorClass(t.color), t.fontStyle && t.fontStyle & 1 ? 'tk-i' : null, t.fontStyle && t.fontStyle & 2 ? 'tk-b' : null]
      .filter(Boolean)
      .join(' ');
    const want = classes || null;
    if (want !== open) {
      if (open) html += '</span>';
      if (want) html += `<span class="${want}">`;
      open = want;
    }
    html += escapeHtml(t.content);
  }
  if (open) html += '</span>';

  return html;
}
