import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The dashboard's buttons (AGENTS.md, «Los botones de acción»): one class,
// one height, and only text. What a page puts in its two places is looked
// at in its own test; what every button shares is here.

const ROOT = resolve(import.meta.dirname, '..', '..');
const APPS = ['src/apps/dashboard/src', 'src/apps/live/src'];
const CSS = readFileSync(join(ROOT, 'src/apps/dashboard/public/app.css'), 'utf8');

const pages = APPS.flatMap((app) =>
  readdirSync(join(ROOT, app), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
    .map((file) => join(ROOT, app, file)),
);

// Each button's class and what it holds, with where it is.
const BUTTON = /<(button|a)\b((?:[^>]|=>)*?)>(.*?)<\/\1>/gs;
const buttons = pages.flatMap((path) => {
  const text = readFileSync(path, 'utf8');

  return [...text.matchAll(BUTTON)]
    .filter((m) => /className=(?:"|\{`)[^"`]*\bbtn-s\b/.test(m[2]!))
    .map((m) => ({ at: `${relative(ROOT, path)}:${text.slice(0, m.index).split('\n').length}`, holds: m[3]!.replace(/\s+/g, ' ').trim() }));
});

describe("the dashboard's buttons", () => {
  it('finds them', () => {
    expect(buttons.length).toBeGreaterThan(100);
  });

  it('hold only text: no arrow out, no dots for a menu, no sign in front', () => {
    const signed = buttons.filter((b) => /↗|⋯|(^|[>'"`] ?)[+✓] ?\p{L}/u.test(b.holds));

    expect(signed).toEqual([]);
  });

  it('end without dots, unless they say what is under way', () => {
    // «Creando…» is a state; «Finalizar…» and «Nuevo despliegue…» are not.
    const dotted = buttons.flatMap((b) =>
      [...b.holds.matchAll(/([\p{L} ]+)…/gu)].filter((m) => !/^(\p{L}+(ando|endo|iendo|yendo))\b/iu.test(m[1]!.trim())).map((m) => `${b.at} ${m[0]}`),
    );

    expect(dotted).toEqual([]);
  });

  it('have no second style: the old classes are gone', () => {
    const old = pages.filter((path) => /className=(?:"|\{`)[^"`]*(?<![\w-])(act-btn|gh|dbtn|ok-solid)(?![\w-])/.test(readFileSync(path, 'utf8')));

    expect(old.map((path) => relative(ROOT, path))).toEqual([]);
    expect(CSS).not.toMatch(/\.(act-btn|dbtn|ok-solid)\b/);
  });

  it('share one height, taller on a phone', () => {
    const heights = [...CSS.matchAll(/--btn-h: (\d+px)/g)].map((m) => m[1]);

    expect(heights).toEqual(['32px', '40px']);
    expect(CSS).toMatch(/\n\.btn-s \{[^}]*min-height: var\(--btn-h\)/);
  });
});
