import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { follow } from './follow.js';

const OLD = 'v2026.12.25-2';
const NEW = 'v2026.12.27-1';
const MINUTE = 60_000;

let dir: string;
let now: number;
const asked = () => existsSync(join(dir, 'inbox', 'request')) && readFileSync(join(dir, 'inbox', 'request'), 'utf8').trim();
const fails = () => {
  rmSync(join(dir, 'inbox', 'request'), { force: true });
  const at = new Date(now).toISOString();
  const status = {
    state: 'failed',
    step: 'download',
    reason: 'space',
    back: false,
    origin: '',
    bytes: 0,
    total: 0,
    version: NEW,
    from: OLD,
    by: '',
    startedAt: at,
    at,
  };
  writeFileSync(join(dir, 'status.json'), JSON.stringify(status));
};

beforeEach(() => {
  now = Date.now();
  dir = mkdtempSync(join(tmpdir(), 'ronin-follow-'));
  mkdirSync(join(dir, 'inbox'));
  writeFileSync(join(dir, 'enabled'), '');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('a runner behind its central node', () => {
  it('takes no more runs, and updates once the ones it has end', () => {
    const f = follow(dir, OLD, () => now);
    f.hear(NEW);
    const holding = f.holding();
    f.tick(false);
    const withRuns = asked();

    f.tick(true);

    expect([holding, withRuns, asked()]).toEqual([true, false, NEW]);
    expect(f.state()).toMatchObject({ version: OLD, follows: true, update: { state: 'going' } });
  });

  it.each([
    ['the same version', OLD],
    ['an older one', 'v2026.12.24-9'],
    ['one that says none', undefined],
  ])('stays as it is with %s', (_, version) => {
    const f = follow(dir, OLD, () => now);

    f.hear(version);
    f.tick(true);

    expect([f.holding(), asked()]).toEqual([false, false]);
  });

  it('goes on working where its machine does not let it update', () => {
    rmSync(join(dir, 'enabled'));
    const f = follow(dir, OLD, () => now);

    f.hear(NEW);
    f.tick(true);

    expect([f.holding(), asked()]).toEqual([false, false]);
    expect(f.state()).toEqual({ version: OLD, follows: false });
  });

  it('tries again by itself ten minutes after a failure, or when it is asked to', () => {
    const f = follow(dir, OLD, () => now);
    f.hear(NEW);
    fails();
    now += 5 * MINUTE;
    f.tick(true);
    const early = asked();
    now += 6 * MINUTE;
    f.tick(true);
    const later = asked();
    fails();

    f.hear(NEW, true);
    f.tick(true);

    expect([early, later, asked()]).toEqual([false, NEW, NEW]);
  });
});
