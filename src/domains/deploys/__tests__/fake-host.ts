import type { CiRun } from '@platform/integrations/contract/code-ci.js';
import type { CodeCapabilities } from '@platform/integrations/contract/code.js';
import { FakeClock } from '@platform/integrations/fakes/common.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';

// The repo's code host for the deploys' tests (#970): the fake integration
// behind codeOf, with what a deploy reads of it. A test mocks codeOf with
// `repoCode`:
//
//   vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => host.repoCode() }));

export class FakeHost {
  readonly fake: FakeCode;
  readonly clock = new FakeClock();
  readonly project: { repo: string };

  constructor(repo = 'acme/app', capabilities: Partial<CodeCapabilities> = {}) {
    this.fake = new FakeCode({ capabilities, clock: this.clock });
    this.project = { repo };
    // The tags ronin pushes with git are on the host too: its releases
    // need them there.
    const publishing = this.fake.releasePublishing;
    if (publishing) {
      const publish = publishing.publishRelease.bind(publishing);
      publishing.publishRelease = async (project, release) => {
        this.fake.world.tag(project, release.tag, release.tag);
        const published = await publish(project, release);
        this.clock.advance(60_000);

        return published;
      };
    }
  }

  repoCode(): RepoCode {
    const { fake, project } = this;

    return { connectionId: fake.connectionId, integration: 'github', site: '', code: fake, project, change: (n) => fake.changeRef(project, n) };
  }

  // A release someone published at `at`. Each one published goes a minute
  // after the one before.
  async release(tag: string, at: string, prerelease = false): Promise<void> {
    this.clock.set(at);
    await this.fake.releasePublishing!.publishRelease(this.project, { tag, title: tag, notes: tag, prerelease });
  }

  // A pull request merged into `base` whose merge left `mergeCommit` there.
  async merged(number: number, title: string, mergeCommit: string, body = '', base = 'main'): Promise<void> {
    const branch = `feat/${number}`;
    if (!this.fake.headOf(this.project.repo, base)) this.fake.world.push(this.project, base);
    this.fake.world.push(this.project, branch, { [`${number}.txt`]: title }, { from: base });
    this.fake.nextNumber = number;
    const ref = await this.fake.openChange({ project: this.project, branch, base, title, body });
    this.fake.world.mergeByHand(ref, { id: '7', login: 'persona' });
    const stored = [...this.fake.changes.values()].find((c) => c.branch === branch)!;
    stored.mergeCommitSha = mergeCommit;
  }

  // The published ones, by tag.
  published(): Map<string, { title: string; prerelease: boolean; url: string }> {
    return this.fake.published.get(this.project.repo) ?? new Map();
  }

  // The CI's runs of a tag now, the newest first: they replace the ones before.
  runs(tag: string, runs: CiRun[]): void {
    this.fake.ciState.runs.get(this.project.repo)?.delete(tag);
    for (const run of [...runs].reverse()) this.fake.world.addRun(this.project, tag, run);
  }
}
