import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listQuotas, noticeOnce, quotaFor, recordQuota } from './quotas.js';

// The quota registry (#508), on the files (no DATABASE_URL). It knows no
// integration: these tests use a kind of their own.
beforeEach(() => {
  process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-quotas-'));
});

describe('quotaFor', () => {
  it('keeps what was last seen, with its details, and an exhausted one expires when its reset passes', async () => {
    await recordQuota({
      resource: 'meter:alpha',
      state: 'exhausted',
      source: 'headers',
      measuredAt: '2026-10-16T02:00:00.000Z',
      resetAt: '2026-10-16T02:40:00.000Z',
      remaining: 0,
    });

    const during = await quotaFor('meter:alpha', new Date('2026-10-16T02:10:00Z'));
    const after = await quotaFor('meter:alpha', new Date('2026-10-16T02:41:00Z'));

    expect(during).toEqual({
      resource: 'meter:alpha',
      kind: 'meter',
      name: 'alpha',
      state: 'exhausted',
      resetAt: '2026-10-16T02:40:00.000Z',
      source: 'headers',
      measuredAt: '2026-10-16T02:00:00.000Z',
      remaining: 0,
    });
    expect(after).toEqual({
      resource: 'meter:alpha',
      kind: 'meter',
      name: 'alpha',
      state: 'available',
      source: 'headers',
      measuredAt: '2026-10-16T02:00:00.000Z',
    });
  });

  it('keeps the details of an available one', async () => {
    await recordQuota({ resource: 'meter:alpha', state: 'available', source: 'headers', measuredAt: '2026-10-16T02:00:00.000Z', remaining: 40 });

    const quota = await quotaFor('meter:alpha');

    expect(quota).toMatchObject({ state: 'available', remaining: 40 });
  });

  it('says when a reset is a guess', async () => {
    await recordQuota({
      resource: 'meter:alpha',
      state: 'exhausted',
      source: 'run',
      measuredAt: '2026-10-16T02:00:00.000Z',
      resetAt: '2026-10-16T03:00:00.000Z',
      resetEstimated: true,
    });

    const quota = await quotaFor('meter:alpha', new Date('2026-10-16T02:30:00Z'));

    expect(quota).toMatchObject({ state: 'exhausted', resetEstimated: true });
  });

  it('is unknown when nothing was seen', async () => {
    expect(await quotaFor('meter:beta')).toEqual({ resource: 'meter:beta', kind: 'meter', name: 'beta', state: 'unknown', source: 'none' });
  });
});

describe('listQuotas', () => {
  it('gives every resource on record, by kind and then by name', async () => {
    const measuredAt = '2026-10-25T12:00:00.000Z';
    await recordQuota({ resource: 'meter:b', state: 'available', source: 's', measuredAt });
    await recordQuota({ resource: 'gauge:z', state: 'exhausted', source: 's', measuredAt, resetAt: '2026-11-01T00:00:00.000Z' });
    await recordQuota({ resource: 'meter:a', state: 'available', source: 's', measuredAt });

    const quotas = await listQuotas(new Date('2026-10-25T12:10:00Z'));

    expect(quotas.map((q) => [q.resource, q.state])).toEqual([
      ['gauge:z', 'exhausted'],
      ['meter:a', 'available'],
      ['meter:b', 'available'],
    ]);
  });
});

// #508: what waits is said once per reset, not on every pass.
describe('noticeOnce', () => {
  it('says yes once per key and reset, again for a new reset, and never lists a notice as a quota', async () => {
    const now = new Date('2026-10-16T02:00:00Z');

    const first = await noticeOnce('claude:a', '2026-10-16T05:00:00.000Z', now);
    const again = await noticeOnce('claude:a', '2026-10-16T05:00:00.000Z', now);
    const other = await noticeOnce('claude:a', '2026-10-16T06:00:00.000Z', now);
    const afterReset = await noticeOnce('claude:a', '2026-10-16T06:00:00.000Z', new Date('2026-10-16T06:00:01Z'));

    expect([first, again, other, afterReset]).toEqual([true, false, true, true]);
    expect(await listQuotas(now)).toEqual([]);
  });
});
