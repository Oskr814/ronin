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

  it('keeps a linked image as one link, with its alt', () => {
    const div = render("## [![Quality Gate Passed](https://example.com/qg.png 'Quality Gate Passed')](https://example.com/dashboard) **Quality Gate passed**");

    const links = [...div.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent]);

    expect(links).toEqual([['https://example.com/dashboard', '[imagen: Quality Gate Passed]']]);
    expect(div.querySelector('h2')?.textContent).toContain('Quality Gate passed');
  });

  it('turns a bare image into a link to its source', () => {
    const div = render('![](https://example.com/i.png)');

    expect(div.querySelector('a')?.textContent).toBe('[imagen]');
    expect(div.querySelector('a')?.getAttribute('href')).toBe('https://example.com/i.png');
  });

  it('loads a proxied host as an image through ronin', () => {
    const src = 'https://sonarsource.github.io/v2/qg-passed-20px.png';
    const div = document.createElement('div');
    div.innerHTML = md(`![](${src})`, 'northwind/shoppingcart', { repos: [], imageHosts: ['sonarsource.github.io'] });

    const img = div.querySelector('img');

    expect(img?.getAttribute('src')).toBe(`/api/md-images?url=${encodeURIComponent(src)}`);
    expect(img?.className).toBe('md-inline');
  });

  it('keeps a linked badge as one link, with the image through ronin', () => {
    const src = 'https://sonarsource.github.io/v2/qg-passed-20px.png';
    const div = document.createElement('div');
    div.innerHTML = md(`## [![Quality Gate Passed](${src})](https://sonarcloud.io/dashboard) **Quality Gate passed**`, 'northwind/shoppingcart', {
      repos: [],
      imageHosts: ['sonarsource.github.io'],
    });

    const links = [...div.querySelectorAll('a')].map((a) => a.getAttribute('href'));

    expect(links).toEqual(['https://sonarcloud.io/dashboard']);
    expect(div.querySelector('img')?.getAttribute('src')).toBe(`/api/md-images?url=${encodeURIComponent(src)}`);
    expect(div.querySelector('h2')?.textContent).toContain('Quality Gate passed');
  });
});
