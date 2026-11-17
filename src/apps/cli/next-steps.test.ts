import { describe, expect, it } from 'vitest';
import { nextSteps } from './next-steps.js';

describe('nextSteps', () => {
  it('in personal mode, says each missing piece with local.sh, in order', () => {
    const steps = nextSteps({ workspace: true, missing: ['issues', 'agent'], personal: true });

    expect(steps).toHaveLength(2);
    expect(steps[0]).toContain('scripts/local.sh connections use-github-issues');
    expect(steps[1]).toContain('claude setup-token');
  });

  it('on a team installation, points at the image CLI and the dashboard', () => {
    const steps = nextSteps({ workspace: true, missing: ['code'], personal: false });

    expect(steps).toEqual([expect.stringContaining('node dist/apps/cli/connections.js set-github-token')]);
  });

  it("names a workspace that isn't the default in the command", () => {
    const [other, base] = [
      nextSteps({ workspace: true, missing: ['issues'], personal: true, slug: 'contoso' }),
      nextSteps({ workspace: true, missing: ['issues'], personal: true, slug: 'default' }),
    ];

    expect(other[0]).toContain('use-github-issues --workspace contoso');
    expect(base[0]).toContain('use-github-issues`');
  });

  it('before the first import, only says to wait for it', () => {
    const steps = nextSteps({ workspace: false, missing: ['code', 'issues', 'agent'], personal: true });

    expect(steps).toEqual([expect.stringContaining('importando tus repositorios')]);
  });

  it('says it is ready when nothing is missing', () => {
    const steps = nextSteps({ workspace: true, missing: [], personal: true });

    expect(steps).toEqual([expect.stringContaining('Delegar a ronin')]);
  });
});
