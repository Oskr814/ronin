import { describe, it, expect } from 'vitest';
import { brotliDecompressSync } from 'node:zlib';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveStatic, withVersions, type StaticAsk } from './static.js';

describe('withVersions', () => {
  it("names each local script and stylesheet with its content's hash, which changes with it", () => {
    const root = mkdtempSync(join(tmpdir(), 'ronin-static-'));
    writeFileSync(join(root, 'portal.js'), 'console.log(1)');
    writeFileSync(join(root, 'portal.css'), 'body{}');
    const html =
      '<link rel="stylesheet" href="/portal.css"><script src="/portal.js"></script><script src="/missing.js"></script><link rel="icon" href="/favicon.svg"><script src="https://cdn.example/x.js"></script>';
    const first = withVersions(html, root);
    expect(first).toMatch(/href="\/portal\.css\?v=[0-9a-f]{10}"/);
    expect(first).toMatch(/src="\/portal\.js\?v=[0-9a-f]{10}"/);
    // Left alone: a file that isn't there, what isn't JS or CSS, another site.
    for (const kept of ['src="/missing.js"', 'href="/favicon.svg"', 'src="https://cdn.example/x.js"']) expect(first).toContain(kept);
    writeFileSync(join(root, 'portal.js'), 'console.log(2)');
    utimesSync(join(root, 'portal.js'), new Date(), new Date(Date.now() + 5000));
    const second = withVersions(html, root);
    expect(second.match(/portal\.js\?v=(\w+)/)?.[1]).not.toBe(first.match(/portal\.js\?v=(\w+)/)?.[1]);
    expect(second.match(/portal\.css\?v=(\w+)/)?.[1]).toBe(first.match(/portal\.css\?v=(\w+)/)?.[1]);
  });
});

// #504: Vite names the dashboard's JS and its pages by their hash, and they import each other by that URL.
describe('withVersions with what Vite names by its hash', () => {
  it('leaves it as it is', () => {
    const root = mkdtempSync(join(tmpdir(), 'ronin-static-'));
    mkdirSync(join(root, 'assets'));
    writeFileSync(join(root, 'assets', 'dashboard-BAtzTKGU.js'), 'export{}');
    writeFileSync(join(root, 'app.css'), 'body{}');

    const html = withVersions('<link href="/app.css"><script type="module" src="/assets/dashboard-BAtzTKGU.js"></script>', root);

    expect(html).toContain('src="/assets/dashboard-BAtzTKGU.js"');
    expect(html).toMatch(/href="\/app\.css\?v=\w{10}"/);
  });
});

describe('serveStatic', () => {
  const root = mkdtempSync(join(tmpdir(), 'ronin-static-'));
  writeFileSync(join(root, 'index.html'), '<p>la app</p>');
  writeFileSync(join(root, 'portal.css'), 'body{}');
  const serve = async (path: string, ask: StaticAsk = {}) => {
    let status = 0;
    let headers: Record<string, string> = {};
    let raw = Buffer.alloc(0);
    const res = {
      writeHead: (s: number, h: Record<string, string> = {}) => {
        status = s;
        headers = h;
        return res;
      },
      end: (b?: string | Buffer) => {
        raw = Buffer.from(b ?? '');
      },
    };
    await serveStatic(path, res as never, root, ask);
    return { status, body: raw.toString(), raw, headers };
  };
  it('answers an app route with the app, also one ending in a release tag (#462)', async () => {
    for (const path of ['/contrasena', '/p/12', '/novedades/northwind/shoppingcart/v1.13.119', '/novedades/acme/app/v2026.10.23-3']) {
      expect(await serve(path), path).toMatchObject({ status: 200, body: '<p>la app</p>' });
    }
  });

  it('serves a file, and a missing one is a 404', async () => {
    expect(await serve('/portal.css')).toMatchObject({ status: 200, body: 'body{}' });
    expect((await serve('/assets/missing.js')).status).toBe(404);
    expect((await serve('/../etc/passwd.txt')).status).toBe(404);
  });

  // #504: over the tailnet nothing in front compresses, and the JS was asked again on every load.
  it('keeps a JS or CSS asked for by its current version a year, and anything else is asked again', async () => {
    const [v] = /v=(\w+)/.exec(withVersions('<link href="/portal.css">', root))!.slice(1);

    const [current, old, bare, html] = await Promise.all([
      serve('/portal.css', { version: v }),
      serve('/portal.css', { version: '0000000000' }),
      serve('/portal.css'),
      serve('/'),
    ]);

    expect(current.headers['Cache-Control']).toBe('public, max-age=31536000, immutable');
    mkdirSync(join(root, 'assets'), { recursive: true });
    writeFileSync(join(root, 'assets', 'Files-DElyMCzS.js'), 'export{}');
    expect((await serve('/assets/Files-DElyMCzS.js')).headers['Cache-Control']).toBe('public, max-age=31536000, immutable');
    expect([old, bare, html].map((r) => r.headers['Cache-Control'])).toEqual(['no-cache', 'no-cache', 'no-cache']);
  });

  it('compresses what is worth it, as the browser takes it, and the same version once', async () => {
    writeFileSync(join(root, 'app.js'), 'console.log("el tablero");\n'.repeat(200));

    const [br, again, plain, small] = await Promise.all([
      serve('/app.js', { acceptEncoding: 'gzip, br' }),
      serve('/app.js', { acceptEncoding: 'br' }),
      serve('/app.js'),
      serve('/portal.css', { acceptEncoding: 'br' }),
    ]);

    expect(br.headers['Content-Encoding']).toBe('br');
    expect(brotliDecompressSync(br.raw).toString()).toBe(plain.body);
    expect(again.raw.equals(br.raw)).toBe(true);
    expect(plain.headers['Content-Encoding']).toBeUndefined();
    expect(small.headers['Content-Encoding']).toBeUndefined();
    expect([br, plain, small].map((r) => r.headers.Vary)).toEqual(['Accept-Encoding', 'Accept-Encoding', 'Accept-Encoding']);
  });
});
