import { disguiser, type Texts } from './disguise.js';

// The copy of the page with its data replaced.

// What may show something no text says: a face, a preview, a drawing.
const PICTURES = 'img, picture, iframe, video, audio, canvas, object, embed';
// Not part of the page: the open menu the report was asked from.
const LEFT_OUT = '.wsm, script';

export function disguisePage(node: HTMLElement, texts: Texts): void {
  const disguise = disguiser(texts);
  node.querySelectorAll(LEFT_OUT).forEach((el) => el.remove());
  node.querySelectorAll<HTMLElement>(PICTURES).forEach((el) => {
    const blank = document.createElement('span');
    blank.className = el.className;
    blank.style.cssText = `display:inline-block;background:var(--rule);width:${el.getAttribute('width') ?? 20}px;height:${el.getAttribute('height') ?? 20}px`;
    el.replaceWith(blank);
  });
  // A drawing inside a drawing: an SVG's own image.
  node.querySelectorAll('image, feImage, use').forEach((el) => el.remove());

  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    text.data = disguise(text.data);
  }
  node.querySelectorAll('input, textarea').forEach((el) => {
    for (const name of ['value', 'placeholder']) {
      const value = el.getAttribute(name);
      if (value) el.setAttribute(name, disguise(value));
    }
  });
  // Drawn from the page's own colors, never from an address.
  node.querySelectorAll<HTMLElement>('[style]').forEach((el) => {
    if (/url\(/i.test(el.getAttribute('style')!)) el.removeAttribute('style');
  });
}
