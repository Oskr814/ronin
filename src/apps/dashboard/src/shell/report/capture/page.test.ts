// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { disguisePage } from './page.js';

describe('disguisePage', () => {
  it('leaves no data in the texts, the boxes or the pictures', () => {
    const page = document.createElement('div');
    page.innerHTML =
      '<div class="wsm">Fabrikam</div><p>Fabrikam</p><b>Buscar</b><input value="Fabrikam" placeholder="Buscar"><textarea>Fabrikam</textarea>' +
      '<img src="/fabrikam.png" alt="Fabrikam"><i style="background:url(/fabrikam.png)"></i><svg><text>Fabrikam</text><image href="/fabrikam.png"></image></svg><iframe src="/fabrikam"></iframe>';

    disguisePage(page, { literals: ['Buscar'], templates: [] });

    expect(page.outerHTML).not.toMatch(/fabrikam/i);
    expect(page.querySelector('b')!.textContent).toBe('Buscar');
    expect(page.querySelector('input')!.getAttribute('placeholder')).toBe('Buscar');
  });
});
