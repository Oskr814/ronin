import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { placeOf } from './pins.js';
import { missingProgram, programRetryAt } from './programs.js';
import { saveState } from './state.js';

// What the rest of ronin asks of the agents' programs (#1381).

const NOW = new Date('2026-12-24T12:03:00Z');
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ronin-programs-'));
  vi.stubEnv('RONIN_AGENTS_DIR', root);
  vi.stubEnv('CLAUDE_COMMAND', 'claude');
});
afterEach(() => vi.unstubAllEnvs());

describe('the program an agent lacks', () => {
  it('is its pinned version, until it is there', () => {
    const before = missingProgram('claude');
    const { dir, pin } = placeOf('claude')!;
    mkdirSync(join(dir, pin.version), { recursive: true });
    writeFileSync(join(dir, pin.version, pin.bin), '');

    expect([before, missingProgram('claude')]).toEqual(['Claude Code', null]);
  });

  it('is none where ronin does not install them, with a command of its own, or for an agent of the image', () => {
    expect(missingProgram('codex')).toBeNull();

    vi.stubEnv('CLAUDE_COMMAND', '/app/bin/scripted-claude');
    expect(missingProgram('claude')).toBeNull();

    vi.stubEnv('CLAUDE_COMMAND', 'claude');
    vi.stubEnv('RONIN_AGENTS_DIR', '');
    expect(missingProgram('claude')).toBeNull();
  });
});

describe('when what waits for it looks again', () => {
  it('is the same time on every pass of a quarter of an hour', async () => {
    const first = await programRetryAt('claude', NOW);
    const later = await programRetryAt('claude', new Date('2026-12-24T12:09:00Z'));

    expect([first.toISOString(), later.toISOString()]).toEqual(['2026-12-24T12:15:00.000Z', '2026-12-24T12:15:00.000Z']);
  });

  it('is when its install is tried again, after one that failed', async () => {
    const place = placeOf('claude')!;
    mkdirSync(place.dir, { recursive: true });
    const retryAt = NOW.getTime() + 60_000;
    await saveState(place, { step: 'failed', got: 0, startedAt: 0, dataAt: 0, auto: true, why: 'x', retryAt });

    expect((await programRetryAt('claude', NOW)).getTime()).toBe(retryAt);
  });
});
