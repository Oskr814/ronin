import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// worker.ts and daemon.ts are processes of their own: they run as soon as
// they load. Imported by the API, each start would launch a spec's process
// with nothing to answer (as live-edit learned).
const HERE = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = /^import (?!type )[^;]*from '\.\/(worker|daemon)\.js'/m;

describe("a spec's entry points", () => {
  it('are imported by nothing but their types', () => {
    // Arrange
    const files = readdirSync(HERE).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

    // Act
    const importing = files.filter((f) => ENTRY.test(readFileSync(join(HERE, f), 'utf8')));

    // Assert
    expect(importing).toEqual([]);
  });
});
