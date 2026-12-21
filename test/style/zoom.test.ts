import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// A request's images, whole: a tall one (a screenshot taken on a phone) went
// past the bottom of the zoom, because the image's max-height: 100% resolves
// against a grid track, and an auto track grows with the image. The tracks
// are bounded (minmax(0, 1fr)), and the request's thumbnails show the whole
// image instead of cropping it.
const read = (path: string) => readFileSync(join(import.meta.dirname, '../../src/apps', path), 'utf8');

// The declarations of the rule with exactly this selector, outside media queries.
function rule(css: string, selector: string): string {
  const at = css.indexOf(`\n${selector} {\n`);
  if (at < 0) throw new Error(`no rule ${selector}`);

  const start = at + selector.length + 4;

  return css.slice(start, css.indexOf('}', start));
}

describe('the zoom on a request image', () => {
  it('keeps the dashboard lightbox inside the screen', () => {
    const css = read('dashboard/public/app.css');

    const box = rule(css, '.lightbox .lb');
    const cell = rule(css, '.lightbox figure div');
    const img = rule(css, '.lightbox img');

    expect(box).toContain('grid-auto-rows: minmax(0, 1fr);');
    expect(cell).toContain('grid-template: minmax(0, 1fr) / minmax(0, 1fr);');
    expect(img).toContain('max-height: 100%;');
  });

  it('keeps the portal zoom inside the screen', () => {
    const css = read('portal/public/portal.css');

    const box = rule(css, '.lb');
    const img = rule(css, '.lb img');

    expect(box).toContain('grid-template: minmax(0, 1fr) / minmax(0, 1fr);');
    expect(img).toContain('max-height: 100%;');
  });

  it("shows a request's thumbnails whole in the dashboard", () => {
    const css = read('dashboard/public/app.css');

    const thumb = rule(css, '.pd-thumbs img');

    expect(thumb).toContain('object-fit: contain;');
  });
});
