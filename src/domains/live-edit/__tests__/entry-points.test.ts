import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// worker.ts and daemon.ts are processes of their own: they run as soon as
// they load. Imported by the API (routes.ts did, for a constant), each API
// start launched a session's process with nothing to open.
const HERE = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = /^import (?!type )[^;]*from '\.\/(worker|daemon)\.js'/m;

describe("the live session's entry points", () => {
  it('are imported by nothing but their types', () => {
    const importing = readdirSync(HERE)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter((f) => ENTRY.test(readFileSync(join(HERE, f), 'utf8')));

    expect(importing).toEqual([]);
  });
});
