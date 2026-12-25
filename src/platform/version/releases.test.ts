import { describe, expect, it, vi } from 'vitest';
import { compareVersions, isVersion, readReleases } from './releases.js';

const PULL = 'https://github.com/Oskr814/ronin/pull';
const release = (tag_name: string, over: object = {}) => ({
  tag_name,
  html_url: `https://github.com/Oskr814/ronin/releases/tag/${tag_name}`,
  published_at: '2026-12-26T10:00:00Z',
  draft: false,
  prerelease: false,
  body: '',
  ...over,
});
const github = (releases: unknown[], status = 200) => vi.fn(async () => new Response(JSON.stringify(releases), { status })) as unknown as typeof fetch;

describe('the published versions', () => {
  it('are ordered by their numbers, not by their text', () => {
    expect(compareVersions('v2026.12.24-10', 'v2026.12.24-9')).toBeGreaterThan(0);
    expect(compareVersions('v2027.01.02-1', 'v2026.12.31-4')).toBeGreaterThan(0);
    expect(compareVersions('v2026.12.24-1', 'v2026.12.24-1')).toBe(0);
    expect(isVersion('live-2026-12-24')).toBe(false);
  });

  it('leaves out drafts, pre-releases and tags that are not a version, the newest first', async () => {
    const fetcher = github([
      release('v2026.12.24-1'),
      release('v2026.12.25-2'),
      release('v2026.12.27-1', { draft: true }),
      release('v2026.12.26-1', { prerelease: true }),
      release('prueba'),
    ]);

    const releases = await readReleases(fetcher);

    expect(releases.map((r) => r.version)).toEqual(['v2026.12.25-2', 'v2026.12.24-1']);
  });

  it("reads what each one brings from its pull requests' titles", async () => {
    const body = [
      "## What's Changed",
      `* feat(tablero): delegar varios issues de un épico (#1146) by @persona in ${PULL}/1417`,
      `* fix: restaurar un respaldo (#1381) by @persona in ${PULL}/1415`,
      `* fix!: el puerto cambia by @persona in ${PULL}/1416`,
      `* docs: el tono by @persona in ${PULL}/1419`,
      '',
      '**Full Changelog**: https://github.com/Oskr814/ronin/compare/a...b',
    ].join('\r\n');

    const [read] = await readReleases(github([release('v2026.12.25-2', { body })]));

    expect(read).toMatchObject({
      news: ['Delegar varios issues de un épico'],
      fixes: 2,
      byHand: [{ title: 'El puerto cambia', url: `${PULL}/1416` }],
    });
  });

  it('fails when GitHub does not give them', async () => {
    await expect(readReleases(github([], 403))).rejects.toThrow('GitHub respondió 403');
  });
});
