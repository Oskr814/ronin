import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withActiveRepo } from './repo-context.js';
import { storedManifestLine } from './stored-manifest.js';

const TEXT = '{"apps": {"web": {"path": "web"}}}';
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ronin-stored-manifest-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const run = (stored: boolean) =>
  withActiveRepo(
    { productRepo: 'northwind/shoppingcart', productRepoPath: dir, ...(stored ? { appManifest: { text: TEXT, by: 'jefa', at: '2026-12-09T00:00:00Z' } } : {}) },
    () => storedManifestLine(dir),
  );

describe('storedManifestLine', () => {
  it('hands the run the manifest ronin keeps (#925)', async () => {
    const line = await run(true);

    expect(line).toContain('never add it to the repo');
    expect(line).toContain(TEXT);
  });

  it('says nothing when ronin keeps none, and still hands it when the checkout has its own, which it wins over', async () => {
    const none = await run(false);
    await writeFile(join(dir, 'ronin.app.json'), '{}');
    const own = await run(true);

    expect(none).toBe('');
    expect(own).toContain(TEXT);
    expect(own).toContain('is not what ronin uses');
  });
});
