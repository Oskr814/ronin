import { describe, expect, it } from 'vitest';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { acceptedEncoding, compress, compressible, varyOnEncoding } from './compress.js';

describe('acceptedEncoding', () => {
  it('takes brotli first, then gzip, as the browser offers them', () => {
    const offers = ['gzip, deflate, br, zstd', 'gzip', ['gzip', 'br'], 'br;q=0, gzip;q=0.5', '*', 'identity', '', undefined];

    const chosen = offers.map((offer) => acceptedEncoding(offer));

    expect(chosen).toEqual(['br', 'gzip', 'br', 'gzip', 'br', null, null, null]);
  });
});

describe('compress', () => {
  it('gives back what it was given, smaller', async () => {
    const body = Buffer.from(JSON.stringify({ items: Array.from({ length: 200 }, (_, i) => ({ id: i, title: 'El total no suma el envío' })) }));

    const [br, gz] = await Promise.all([compress(body, 'br'), compress(body, 'gzip', 'best')]);

    expect(brotliDecompressSync(br).equals(body)).toBe(true);
    expect(gunzipSync(gz).equals(body)).toBe(true);
    expect(br.length).toBeLessThan(body.length / 5);
  });
});

describe('compressible', () => {
  it('is text, JSON, JS and SVG, never a stream of events or a font', () => {
    const types = [
      'application/json; charset=utf-8',
      'text/javascript; charset=utf-8',
      'text/css',
      'image/svg+xml',
      'text/event-stream',
      'font/woff2',
      'image/png',
    ];

    const which = types.map(compressible);

    expect(which).toEqual([true, true, true, true, false, false, false]);
  });
});

describe('varyOnEncoding', () => {
  it('adds Accept-Encoding once to what Vary already names', () => {
    const vary = [undefined, 'Cookie', 'cookie, accept-encoding'].map(varyOnEncoding);

    expect(vary).toEqual(['Accept-Encoding', 'Cookie, Accept-Encoding', 'cookie, accept-encoding']);
  });
});
