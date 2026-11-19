import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The dashboard's spacing scale (#683): every margin, padding and gap is one
// of the --s-* tokens (app.css :root). The parts already moved to it can't
// take a px value again, and the rest can only have fewer: each PR that
// moves another part lowers LEFT.
const CSS = readFileSync(join(import.meta.dirname, '../../src/apps/dashboard/public/app.css'), 'utf8');
const ON_SCALE = /\.(aj|int)-|\.login/;
// Out of the scale, in what isn't moved yet. Lower it when a part moves.
const LEFT = 855;

const SPACING = /^\s*((?:margin|padding)(?:-[a-z-]+)?|gap|row-gap|column-gap)\s*:\s*([^;]+);/;

// Each spacing declaration with a px value over 2 (a hairline is an exception), with its rule's selector.
function offScale(): Array<{ selector: string; line: string }> {
  const found: Array<{ selector: string; line: string }> = [];
  const selectors: string[] = [];
  let pending = '';
  for (const line of CSS.split('\n')) {
    const spacing = SPACING.exec(line);
    if (spacing && /(^|[\s(-])([3-9]|\d{2,})(\.\d+)?px/.test(spacing[2])) found.push({ selector: selectors.join(' '), line: line.trim() });
    if (line.includes('{')) {
      selectors.push((pending + line.slice(0, line.indexOf('{'))).trim());
      pending = '';
    } else if (!spacing && line.trim() && !line.trim().startsWith('/*') && !line.includes('}') && !line.trim().endsWith(';')) pending += `${line.trim()} `;
    for (let i = 0; i < (line.match(/}/g) ?? []).length; i++) selectors.pop();
  }
  return found;
}

describe('the spacing scale', () => {
  it('has its tokens on :root', () => {
    for (const [token, px] of [
      ['--s-1', 4],
      ['--s-2', 8],
      ['--s-3', 12],
      ['--s-4', 16],
      ['--s-5', 24],
      ['--s-6', 32],
      ['--s-7', 48],
    ])
      expect(CSS).toContain(`${token}: ${px}px;`);
  });

  it('is all there is in Ajustes and the login', () => {
    const inScope = offScale().filter((d) => ON_SCALE.test(d.selector));

    expect(inScope).toEqual([]);
  });

  it('only shrinks elsewhere', () => {
    expect(offScale().length).toBeLessThanOrEqual(LEFT);
  });
});
