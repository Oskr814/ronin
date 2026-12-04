import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const { downloadImage, imageSource, MAX_IMAGE_BYTES } = await import('../media.js');

afterEach(() => vi.unstubAllGlobals());

describe('an update’s screenshots (#462)', () => {
  it('only from GitHub’s own addresses, of this repo, and never a «before»', () => {
    expect(imageSource('https://github.com/user-attachments/assets/3f2a-11', 'acme/app')).toEqual({
      url: 'https://github.com/user-attachments/assets/3f2a-11',
      auth: true,
    });
    expect(imageSource('https://github.com/acme/app/blob/evidence/shots/despues-1.png?raw=true', 'acme/app')).toEqual({
      url: 'https://api.github.com/repos/acme/app/contents/shots/despues-1.png?ref=evidence',
      auth: true,
      accept: 'application/vnd.github.raw',
    });
    expect(imageSource('https://raw.githubusercontent.com/acme/app/evidence/shots/despues-2.png', 'acme/app')?.url).toBe(
      'https://api.github.com/repos/acme/app/contents/shots/despues-2.png?ref=evidence',
    );
    expect(imageSource('https://private-user-images.githubusercontent.com/1/x.png?jwt=t', 'acme/app')).toMatchObject({ auth: false });
    for (const bad of [
      'https://github.com/acme/app/blob/evidence/shots/antes-1.png?raw=true',
      'https://github.com/otra/app/blob/main/a.png',
      'http://github.com/user-attachments/assets/x',
      'https://evil.example/a.png',
      'https://github.com/acme/app/pull/3',
      'no es una url',
    ]) {
      expect(imageSource(bad, 'acme/app'), bad).toBeNull();
    }
  });

  it('saves an image with ronin’s token, and nothing that isn’t one or is too big', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ronin-media-'));
    const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.endsWith('ok')) return new Response(Buffer.from('img'), { status: 200, headers: { 'content-type': 'image/jpeg' } });
      if (url.endsWith('html')) return new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } });
      return new Response(Buffer.alloc(10), { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(MAX_IMAGE_BYTES + 1) } });
    });
    vi.stubGlobal('fetch', fetch);
    expect(await downloadImage('https://github.com/user-attachments/assets/ok', 'acme/app', dir, '1-1')).toBe('1-1.jpg');
    expect(readFileSync(join(dir, '1-1.jpg'), 'utf8')).toBe('img');
    expect(fetch.mock.calls[0][1]).toMatchObject({ headers: { Authorization: expect.stringMatching(/^Bearer /) } });
    expect(await downloadImage('https://github.com/user-attachments/assets/html', 'acme/app', dir, '1-2')).toBeNull();
    expect(await downloadImage('https://github.com/user-attachments/assets/big', 'acme/app', dir, '1-3')).toBeNull();
    expect(await downloadImage('https://evil.example/a.png', 'acme/app', dir, '1-4')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
