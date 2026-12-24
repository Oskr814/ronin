import { describe, expect, it } from 'vitest';
import { nextSteps } from './next-steps.js';

describe('nextSteps', () => {
  it('in personal mode, says each missing piece with local.sh, in order', () => {
    const steps = nextSteps({ workspace: true, missing: ['issues', 'agent'], personal: true });

    expect(steps).toHaveLength(2);
    expect(steps[0]).toContain('scripts/local.sh connections use-github-issues');
    expect(steps[1]).toContain('scripts/local.sh claude-token');
  });

  it('on a team installation, points at the image CLI and the dashboard', () => {
    const steps = nextSteps({ workspace: true, missing: ['code'], personal: false });

    expect(steps).toEqual([expect.stringContaining('node dist/apps/cli/connections.js set-github-token')]);
  });

  it('names the workspace in the command when it has one to name', () => {
    const [other, base] = [
      nextSteps({ workspace: true, missing: ['issues'], personal: true, slug: 'contoso' }),
      nextSteps({ workspace: true, missing: ['issues'], personal: true }),
    ];

    expect(other[0]).toContain('use-github-issues --workspace contoso');
    expect(base[0]).toContain('use-github-issues`');
  });

  it('without a workspace, only says to create it', () => {
    const steps = nextSteps({ workspace: false, missing: ['code', 'issues', 'agent'], personal: true });

    expect(steps).toEqual([expect.stringContaining('Todavía no hay un workspace')]);
  });

  it('with a workspace without repos, says where to add them before the rest', () => {
    const steps = nextSteps({ workspace: true, repos: false, missing: ['code', 'issues'], personal: true });

    expect(steps).toHaveLength(3);
    expect(steps[0]).toContain('pega un token o crea una GitHub App');
    expect(steps[1]).toContain('GitHub → Repositorio nuevo');
    expect(steps[2]).toContain('use-github-issues');
  });

  it('says it is ready when nothing is missing', () => {
    const steps = nextSteps({ workspace: true, missing: [], personal: true });

    expect(steps).toEqual([expect.stringContaining('elige Delegar')]);
  });
});
