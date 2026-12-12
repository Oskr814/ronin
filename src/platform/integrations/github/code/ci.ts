import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { Check, ProjectRef } from '@platform/integrations/contract/code.js';
import type { CiJobs, CiRun, FailedCheck, NewRelease, ReleasePublishing } from '@platform/integrations/contract/code-ci.js';
import { IntegrationError, isIntegrationError } from '@platform/integrations/contract/errors.js';
import { repoOf } from '../shared.js';
import type { GithubCodeCore } from './core.js';

// GitHub Actions and Releases (#970, contract/code-ci.ts).

const FAILED_FIRST = 10;

// A check run of GitHub Actions links to its job: its log is there.
const ACTIONS_JOB_URL = /\/actions\/runs\/\d+\/job(?:s)?\/(\d+)/;

// GitHub's note on a job it didn't start because the account's Actions
// minutes ran out (#474): such a job has no log.
export const OUT_OF_MINUTES = /spending limit|account payments|billing/i;

const FAILED_RUN = ['failure', 'cancelled', 'timed_out', 'startup_failure'];

const RUNS_FIRST = 20;

interface RestRun {
  id: number;
  name: string | null;
  status: string;
  conclusion: string | null;
  event: string;
  head_sha: string;
  html_url: string;
}

function stateOf(run: RestRun): Check['state'] {
  if (run.status !== 'completed') return 'pending';
  if (run.conclusion === 'success' || run.conclusion === 'neutral') return 'success';
  if (run.conclusion === 'skipped') return 'skipped';

  return 'failure';
}

export class GithubCiJobs implements CiJobs {
  constructor(
    private readonly core: GithubCodeCore,
    private readonly read: (ref: ExternalRef) => Promise<{ checks: Check[] }>,
  ) {}

  async failedChecks(ref: ExternalRef, opts: { first?: number; skip?: (name: string) => boolean } = {}): Promise<FailedCheck[]> {
    const { repo } = this.core.parseRef(ref);
    const failed = (await this.read(ref)).checks.filter((c) => c.state === 'failure' && !opts.skip?.(c.name)).slice(0, opts.first ?? FAILED_FIRST);

    return Promise.all(
      failed.map(async (check): Promise<FailedCheck> => {
        const job = check.url ? ACTIONS_JOB_URL.exec(check.url)?.[1] : undefined;
        const base = { name: check.name, log: '', outOfMinutes: false, ...(check.url ? { url: check.url } : {}) };
        if (!job) return base;

        try {
          return { ...base, log: await this.core.client.text(`/repos/${repo.fullName}/actions/jobs/${job}/logs`, 'application/vnd.github+json') };
        } catch (error) {
          if (!isIntegrationError(error, 'not_found') && !isIntegrationError(error, 'forbidden') && !isIntegrationError(error, 'invalid')) throw error;

          return { ...base, outOfMinutes: await this.ranOutOfMinutes(repo.fullName, job) };
        }
      }),
    );
  }

  async rerunFailedChecks(ref: ExternalRef, as: IdentityRef): Promise<number> {
    const { repo, number } = this.core.parseRef(ref);
    const client = await this.core.clientOf(as);
    const pull = await this.core.restPull(client, repo, number);
    const { data } = await client.rest<{ workflow_runs: RestRun[] }>('GET', `/repos/${repo.fullName}/actions/runs?head_sha=${pull.head.sha}&per_page=100`);
    const failed = data.workflow_runs.filter((r) => r.status === 'completed' && FAILED_RUN.includes(r.conclusion ?? ''));

    for (const run of failed) await client.rest('POST', `/repos/${repo.fullName}/actions/runs/${run.id}/rerun-failed-jobs`);

    return failed.length;
  }

  async runsOf(project: ProjectRef, refName: string): Promise<CiRun[]> {
    const repo = repoOf(project.repo);
    const { data } = await this.core.client.rest<{ workflow_runs: RestRun[] }>(
      'GET',
      `/repos/${repo.fullName}/actions/runs?branch=${encodeURIComponent(refName)}&per_page=${RUNS_FIRST}`,
    );

    return data.workflow_runs.map((r) => ({ id: String(r.id), name: r.name ?? '', state: stateOf(r), event: r.event, headSha: r.head_sha, url: r.html_url }));
  }

  private async ranOutOfMinutes(repo: string, job: string): Promise<boolean> {
    try {
      const { data } = await this.core.client.rest<Array<{ message?: string }>>('GET', `/repos/${repo}/check-runs/${job}/annotations`);

      return data.some((n) => OUT_OF_MINUTES.test(n.message ?? ''));
    } catch {
      return false;
    }
  }
}

// A release of a tag already pushed (`gh release create --verify-tag`):
// GitHub would otherwise make the tag from the default branch.
export class GithubReleases implements ReleasePublishing {
  constructor(private readonly core: GithubCodeCore) {}

  async publishRelease(project: ProjectRef, release: NewRelease): Promise<{ url: string }> {
    const repo = repoOf(project.repo);
    const tag = encodeURIComponent(release.tag);
    const known = await this.core.client.rest<{ html_url: string }>('GET', `/repos/${repo.fullName}/releases/tags/${tag}`).catch((error: unknown) => {
      if (isIntegrationError(error, 'not_found')) return null;
      throw error;
    });
    if (known) return { url: known.data.html_url };

    await this.core.client.rest('GET', `/repos/${repo.fullName}/git/ref/tags/${tag}`).catch((error: unknown) => {
      if (isIntegrationError(error, 'not_found'))
        throw new IntegrationError('invalid', `GitHub: no hay un tag ${release.tag} en ${repo.fullName}`, { cause: error });
      throw error;
    });

    const { data } = await this.core.client.rest<{ html_url: string }>('POST', `/repos/${repo.fullName}/releases`, {
      tag_name: release.tag,
      name: release.title,
      body: release.notes,
      prerelease: release.prerelease,
    });

    return { url: data.html_url };
  }
}
