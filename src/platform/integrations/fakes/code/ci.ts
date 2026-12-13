import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { ProjectRef } from '@platform/integrations/contract/code.js';
import type { CiJobs, CiRun, FailedCheck, NewRelease, ReleasePublishing } from '@platform/integrations/contract/code-ci.js';
import type { Release } from '@platform/integrations/contract/activity.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { FakeCode } from '../code.js';

// The CI and the releases of the fake code host (code.ts).

const FAILED_FIRST = 10;

export class FakeCiJobs implements CiJobs {
  constructor(private readonly fake: FakeCode) {}

  async failedChecks(ref: ExternalRef, opts: { first?: number; skip?: (name: string) => boolean } = {}): Promise<FailedCheck[]> {
    this.fake.failures.check('failedChecks');

    const change = this.fake.find(ref);
    const head = this.fake.headOf(change.repo, change.branch)!;
    const logs = this.fake.ciState.logs.get(head);

    return [...(this.fake.checks.get(head)?.values() ?? [])]
      .filter((c) => c.state === 'failure' && !opts.skip?.(c.name))
      .slice(0, opts.first ?? FAILED_FIRST)
      .map((c) => ({ name: c.name, log: '', outOfMinutes: false, ...(c.url ? { url: c.url } : {}), ...logs?.get(c.name) }));
  }

  // The failed ones start over: pending again.
  async rerunFailedChecks(ref: ExternalRef, _as: IdentityRef): Promise<number> {
    this.fake.failures.check('rerunFailedChecks');

    const change = this.fake.find(ref);
    const failed = [...(this.fake.checks.get(this.fake.headOf(change.repo, change.branch)!)?.values() ?? [])].filter((c) => c.state === 'failure');
    for (const check of failed) this.fake.world.setCheck(ref, check.name, 'pending', check.url);

    return failed.length;
  }

  async runsOf(project: ProjectRef, refName: string): Promise<CiRun[]> {
    this.fake.failures.check('runsOf');

    return (this.fake.ciState.runs.get(project.repo)?.get(refName) ?? []).map((run) => ({ ...run }));
  }
}

export class FakeReleases implements ReleasePublishing {
  constructor(private readonly fake: FakeCode) {}

  async publishRelease(project: ProjectRef, release: NewRelease): Promise<{ url: string }> {
    this.fake.failures.check('publishRelease');

    if (!this.fake.tags.get(project.repo)?.has(release.tag)) throw new IntegrationError('invalid', `no hay un tag ${release.tag} en ${project.repo}`);

    const published = this.fake.published.get(project.repo) ?? new Map();
    this.fake.published.set(project.repo, published);
    const known = published.get(release.tag);
    if (known) return { url: known.url };

    const url = `https://code.example.com/${project.repo}/releases/tag/${encodeURIComponent(release.tag)}`;
    published.set(release.tag, { title: release.title, prerelease: release.prerelease, at: this.fake.clock.now(), url });

    return { url };
  }

  // The ones published since `since`, the newest first, `first` of them.
  async list(project: ProjectRef, since: Date, first = Infinity): Promise<Release[]> {
    this.fake.failures.check('releases');

    // At the same time, the last published first.
    return [...(this.fake.published.get(project.repo) ?? new Map()).entries()]
      .reverse()
      .filter(([, r]) => r.at >= since)
      .sort(([, a], [, b]) => b.at.getTime() - a.at.getTime())
      .slice(0, first)
      .map(([tag, r]) => ({ tag, name: r.title || tag, url: r.url, publishedAt: r.at, prerelease: r.prerelease }));
  }
}
