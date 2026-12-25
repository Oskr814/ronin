import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { MetricsWorkspace } from '../sync.js';

const syncWorkspace = vi.fn();
const lastSync = vi.fn();
vi.mock('../sync.js', () => ({
  syncWorkspace: (ws: MetricsWorkspace) => syncWorkspace(ws),
  lastSync: (ws: MetricsWorkspace) => lastSync(ws),
  metricsWorkspaces: async () => [],
}));
vi.mock('../read.js', () => ({ readTeamData: async () => ({ issues: [], prs: [], releases: [] }), roninName: () => 'ronin-bot' }));
vi.mock('../blocked.js', () => ({ listRoninBlocks: async () => [] }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@domains/review/asks/store.js', () => ({ readAsks: async () => ({ started: false, prs: 0, asks: [] }) }));

const { metricsView, parsePeriod, resetMetricsCache } = await import('../view.js');

const ws = (slug: string): MetricsWorkspace => ({ id: slug, slug, name: slug, repos: [`acme/${slug}`], issuesConnection: '1', codeConnection: '2' });

beforeEach(() => {
  vi.clearAllMocks();
  resetMetricsCache();
});

describe('metricsView', () => {
  it('waits for the first read, then reads again only after 10 minutes', async () => {
    let synced: string | null = null;
    lastSync.mockImplementation(async () => synced);
    syncWorkspace.mockImplementation(async () => {
      synced = '2026-10-19T12:00:00.000Z';
    });

    const first = await metricsView([ws('tienda')], 30, null, Date.now());
    await metricsView([ws('tienda')], 7, null, Date.now() + 60_000);

    expect(first.sources).toEqual([{ workspace: 'tienda', syncedAt: '2026-10-19T12:00:00.000Z' }]);
    expect(syncWorkspace).toHaveBeenCalledTimes(1);
  });

  it('keeps what it has, with the error, when a read fails', async () => {
    lastSync.mockResolvedValue('antes');
    syncWorkspace.mockResolvedValueOnce(undefined);
    await metricsView([ws('tienda')], 30, null, Date.now());
    syncWorkspace.mockRejectedValueOnce(new Error('HTTP 502\ndetalle'));
    await metricsView([ws('tienda')], 30, null, Date.now() + 11 * 60_000);
    await new Promise((r) => setTimeout(r, 0));

    const view = await metricsView([ws('tienda')], 30, null, Date.now() + 11 * 60_000);

    expect(view.sources).toEqual([{ workspace: 'tienda', syncedAt: 'antes', error: 'HTTP 502' }]);
  });

  it('reads only the workspace asked for', async () => {
    lastSync.mockResolvedValue('x');
    syncWorkspace.mockResolvedValue(undefined);

    const view = await metricsView([ws('tienda'), ws('panel')], 30, 'panel', Date.now());

    expect(syncWorkspace).toHaveBeenCalledWith(expect.objectContaining({ slug: 'panel' }));
    expect(view.sources.map((s) => s.workspace)).toEqual(['panel']);
    expect(view.workspaces).toEqual([
      { slug: 'tienda', name: 'tienda' },
      { slug: 'panel', name: 'panel' },
    ]);
  });
});

describe('parsePeriod', () => {
  it('takes 7, 30 or 90 days, 30 by default', () => {
    expect(parsePeriod(null)).toBe(30);
    expect(parsePeriod('90')).toBe(90);
    expect(parsePeriod('14')).toBeNull();
  });
});
