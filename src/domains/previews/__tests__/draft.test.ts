import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let dir: string;
vi.mock('@domains/runtime/app.js', () => ({ appStateDir: async () => join(dir, 'state') }));

const { manifestDraft } = await import('../preview/draft.js');

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ronin-draft-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('manifestDraft', () => {
  it('gives back what it kept, with the last tries only, until it is dropped', async () => {
    const draft = manifestDraft(dir);
    const tried = Array.from({ length: 12 }, (_, i) => `intento ${i + 1}`);

    await draft.write({ text: '{}', reason: 'espera a la base', tried });
    const kept = await draft.read();
    await draft.drop();

    expect(kept).toEqual({ text: '{}', reason: 'espera a la base', tried: tried.slice(-8) });
    expect(await draft.read()).toBeNull();
  });

  it('is none when there is no file, or it is not a draft', async () => {
    const draft = manifestDraft(dir);
    const before = await draft.read();
    await draft.write({ text: '{}', reason: 'x', tried: [] });
    const file = join(dir, 'state', 'manifest-draft.json');
    await writeFile(file, (await readFile(file, 'utf8')).slice(0, 5));

    const broken = await draft.read();

    expect(before).toBeNull();
    expect(broken).toBeNull();
  });
});
