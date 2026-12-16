import { describe, expect, it } from 'vitest';
import { slowDiscovery, timedPart } from './discovery-timing.js';

describe('timedPart (#1049)', () => {
  it('keeps what each part took, also when it fails', async () => {
    // Arrange
    const parts: Record<string, number> = {};

    // Act
    const value = await timedPart(parts, 'ingest', async () => 7);
    const failed = await timedPart(parts, 'openPrs', async () => Promise.reject(new Error('no'))).catch((error: Error) => error.message);

    // Assert
    expect(value).toBe(7);
    expect(failed).toBe('no');
    expect(Object.keys(parts)).toEqual(['ingest', 'openPrs']);
    expect(parts.ingest).toBeGreaterThanOrEqual(0);
  });
});

describe('slowDiscovery (#1049)', () => {
  it('says nothing under the limit, and the slowest part over it', () => {
    // Act
    const quick = slowDiscovery(5_000, { ingest: 4_000 });
    const slow = slowDiscovery(74_800, { ingest: 70_120, inProgress: 3_000, issues: 1_000 });
    const bare = slowDiscovery(30_000, {});

    // Assert
    expect(quick).toBeNull();
    expect(slow).toBe('descubrimiento lento: 74.8 s, lo más lento fue ingest (70.1 s)');
    expect(bare).toBe('descubrimiento lento: 30.0 s');
  });
});
