import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askUpdate, cancelUpdate, readUpdates } from './updates.js';

const VERSION = 'v2026.12.27-1';
const STATUS = {
  state: 'going',
  step: 'backup',
  reason: '',
  back: false,
  origin: 'checked',
  bytes: 5,
  total: 5,
  version: VERSION,
  from: 'v2026.12.25-2',
  by: 'ana',
  startedAt: '2026-12-27T10:00:00Z',
  at: '2026-12-27T10:01:00Z',
};

let dir: string;
const file = (...path: string[]) => join(dir, ...path);
const aged = (path: string, seconds: number) => {
  const at = new Date(Date.now() - seconds * 1000);
  utimesSync(path, at, at);
};
const tell = (over: object = {}) => writeFileSync(file('status.json'), JSON.stringify({ ...STATUS, ...over }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ronin-updates-'));
  mkdirSync(file('inbox'));
  writeFileSync(file('enabled'), '');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('asking the machine for an update', () => {
  it('leaves the version and who asked, and it goes from then on', () => {
    const refused = askUpdate(dir, VERSION, 'ana');

    expect(refused).toBeNull();
    expect(readFileSync(file('inbox', 'request'), 'utf8')).toBe(`${VERSION} ana\n`);
    expect(readUpdates(dir)).toMatchObject({ oneClick: true, update: { state: 'going', step: 'download', version: VERSION, by: 'ana' } });
  });

  it('is refused where nobody turned it on, and with another one going', () => {
    tell();
    const twice = askUpdate(dir, VERSION, 'ana');
    rmSync(file('enabled'));

    const off = askUpdate(dir, VERSION, 'ana');

    expect(twice).toBe('Ya hay una actualización en curso.');
    expect(off).toContain('no está habilitado');
    expect(askUpdate(null, VERSION, 'ana')).toContain('no está habilitado');
    expect(existsSync(file('inbox', 'request'))).toBe(false);
  });

  it('fails when nobody takes it, and can be asked for again', () => {
    askUpdate(dir, VERSION, 'ana');
    aged(file('inbox', 'request'), 60);

    const { update } = readUpdates(dir);

    expect(update).toMatchObject({ state: 'failed', reason: 'service' });
    expect(askUpdate(dir, VERSION, 'ana')).toBeNull();
  });

  it('is cut short when its status stops being touched', () => {
    tell();
    aged(file('status.json'), 120);

    expect(readUpdates(dir).update).toMatchObject({ state: 'failed', reason: 'interrupted' });
  });

  it('is nothing with a status it does not understand', () => {
    writeFileSync(file('status.json'), '{"state":"otra"}');

    expect(readUpdates(dir)).toEqual({ oneClick: true, update: null });
  });

  it('cancels one not taken yet by taking it back, and one going by saying so', () => {
    askUpdate(dir, VERSION, 'ana');
    cancelUpdate(dir);
    const waiting = readUpdates(dir).update;
    tell();

    cancelUpdate(dir);

    expect(waiting).toBeNull();
    expect(existsSync(file('inbox', 'cancel'))).toBe(true);
  });
});
