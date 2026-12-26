import texts from 'virtual:ui-texts';
import { disguisePage } from './page.js';
import type { PageCopy } from './snapshot.js';

// The page as an image, with its data replaced (page.ts). Drawn whole
// in the browser: nothing leaves it until the person pastes it.

export const asDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

const dataUrl = async (path: string) => asDataUrl(await (await fetch(path)).blob());

// The page's styles, whole: an image loads nothing from outside.
async function styles(): Promise<string> {
  let css = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)).join('\n');
  const fonts = [...new Set([...css.matchAll(/url\("?([^")]+\.woff2)"?\)/g)].map((m) => m[1]!))];
  const inline = await Promise.all(fonts.map(async (path) => [path, await dataUrl(path)] as const));
  for (const [path, data] of inline) css = css.replaceAll(path, data);

  return (
    css
      .replace(/:root/g, 'html')
      // What the CSS writes from an attribute would be data that wasn't replaced.
      .replace(/attr\([^)]*\)/g, '""')
  );
}

export async function drawPage({ node, width, height, top }: PageCopy): Promise<Blob> {
  disguisePage(node, texts);
  const css = `${await styles()}
*{animation:none!important;transition:none!important}
body{overflow:hidden;margin:0;width:${width}px;height:${height}px}
#shell{margin-top:${top}px!important}`;
  const html = new XMLSerializer().serializeToString(node);
  const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%"><html xmlns="http://www.w3.org/1999/xhtml" data-theme="${theme}"><head><style><![CDATA[${css}]]></style></head><body>${html}</body></html></foreignObject></svg>`;

  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  // Its fonts are there a moment after it is.
  await new Promise((resolve) => setTimeout(resolve, 150));

  const scale = width < 800 ? 2 : 1.5;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('El navegador no dibuja la captura.');
  context.scale(scale, scale);
  context.drawImage(image, 0, 0);

  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('El navegador no dibuja la captura.'))), 'image/png'),
  );
}
