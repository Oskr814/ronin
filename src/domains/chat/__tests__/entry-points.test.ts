import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHAT_DAEMON, CHAT_SUMMARY_WORKER, CHAT_WORKER } from '../constants.js';

// worker.ts and daemon.ts are processes of their own: they run as soon as
// they load, so nothing imports them.
const HERE = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = /from '\.\/(worker|daemon|summary-worker)\.js'/;

describe("the chat's entry points", () => {
  it('are named by their path, and imported by nothing', () => {
    // Arrange
    const files = readdirSync(HERE).filter((f) => f.endsWith('.ts'));

    // Act
    const importing = files.filter((f) => ENTRY.test(readFileSync(join(HERE, f), 'utf8')));

    // Assert
    expect(importing).toEqual([]);
    expect([CHAT_WORKER, CHAT_DAEMON, CHAT_SUMMARY_WORKER].map((name) => files.includes(`${name.split('/').at(-1)}.ts`))).toEqual([true, true, true]);
  });
});
