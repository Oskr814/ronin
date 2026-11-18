// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { md } from './md.js';

const render = (text: string) => {
  const div = document.createElement('div');
  div.innerHTML = md(text, 'northwind/shoppingcart', []);
  return div;
};

describe('md', () => {
  it('keeps a task list as checkboxes, disabled', () => {
    const div = render('## Slices\n\n- [ ] Slice 1: Pantalla — PR: #21\n- [x] Slice 2: Correo — PR: #22\n');

    const boxes = [...div.querySelectorAll('input')];

    expect(boxes.map((b) => [b.type, b.checked, b.disabled])).toEqual([
      ['checkbox', false, true],
      ['checkbox', true, true],
    ]);
  });

  it('keeps where an ordered list starts and how a table column aligns', () => {
    const div = render('3. tres\n4. cuatro\n\n| a | b |\n|:-:|--:|\n| 1 | 2 |\n');

    const ol = div.querySelector('ol');
    const th = div.querySelector('th');

    expect(ol?.getAttribute('start')).toBe('3');
    expect(th?.getAttribute('align')).toBe('center');
  });

  it('still drops links that are not http, mailto or an anchor', () => {
    const div = render('[x](javascript:alert(1)) [y](https://example.com)');

    const hrefs = [...div.querySelectorAll('a')].map((a) => a.getAttribute('href'));

    expect(hrefs).toEqual([null, 'https://example.com']);
  });
});
