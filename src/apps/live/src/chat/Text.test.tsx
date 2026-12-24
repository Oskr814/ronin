// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Text } from './Text.js';

// ronin's answers over a preview, drawn as the dashboard draws them (#1173).

afterEach(cleanup);

describe('the text of a message over a preview', () => {
  it('draws its markdown: a heading, a list after a line, code and links', () => {
    // Arrange
    const text = '**Para entender el cambio**\n- `src/pedidos.ts`\n- `src/total.ts`\n\n## Lo que falta\n\nVer [el issue](https://example.com/1).';

    // Act
    const { container } = render(<Text text={text} />);

    // Assert
    expect(container.querySelector('strong')?.textContent).toBe('Para entender el cambio');
    expect([...container.querySelectorAll('li code')].map((c) => c.textContent)).toEqual(['src/pedidos.ts', 'src/total.ts']);
    expect(container.querySelector('h2')?.textContent).toBe('Lo que falta');
    expect(container.querySelector('a')?.getAttribute('target')).toBe('_blank');
  });

  it("sets apart whom it mentions, only in what goes out in someone's name (#1198)", () => {
    const said = render(<Text text="Lo ve @ana-qa" mentions />).container;
    const answer = render(<Text text="Lo ve @ana-qa" />).container;

    expect(said.querySelector('.at')?.textContent).toBe('@ana-qa');
    expect(answer.querySelector('.at')).toBeNull();
  });

  it('leaves out what the page must not run, and the images', () => {
    // Arrange
    const text = 'Hola <script>alert(1)</script><img src="https://example.com/a.png"> <a href="javascript:alert(1)">x</a>';

    // Act
    const { container } = render(<Text text={text} />);

    // Assert
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a')?.getAttribute('href')).toBeNull();
  });
});
