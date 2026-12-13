import { activeRepo } from '@platform/agents/repo-context.js';
import type { Release } from '@platform/integrations/contract/activity.js';
import type { CiRun, NewRelease } from '@platform/integrations/contract/code-ci.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { codeOf, type RepoCode } from '@platform/integrations/registry/code-of.js';

// What a deploy reads and writes of the active repo's code host (#970):
// its releases, what merged into its branch, the runs of a tag and a
// pull request's description. Through the repo's code integration, never
// GitHub by hand. Releases and runs are optional in the contract: without
// them, publishing says so and following a deploy finds no runs.

const repoCode = () => codeOf(activeRepo().productRepo);

// The releases a deploy reads, the newest first: the last of each kind is
// among them, as in the 30 `gh release list` read.
const RELEASES_READ = 30;

// The merged ones the pending changes look at, as `gh pr list` read them.
const MERGED_FIRST = 100;

const unsupported = (repo: RepoCode, what: string) =>
  new IntegrationError('unsupported', `La integración de código de ${repo.project.repo} no ${what}: no se puede desplegar desde ronin.`);

// Whether the host reads and publishes releases: without them, nothing
// here deploys.
export async function hasReleases(): Promise<boolean> {
  const { code } = await repoCode();

  return Boolean(code.releases && code.releasePublishing);
}

// The last published releases, drafts left out, the newest first.
export async function listReleases(): Promise<Release[]> {
  const repo = await repoCode();
  if (!repo.code.releases) throw unsupported(repo, 'lee releases');

  return repo.code.releases(repo.project, new Date(0), { first: RELEASES_READ });
}

// The changes merged into `base`, the last first, with the commit their
// merge left on it (a merge commit or the squash): what a deploy carries,
// by pull request (#158), in a repo whose merge commits don't name theirs.
export async function listMergedPrs(base: string): Promise<Array<{ number: number; title: string; mergeCommit: string }>> {
  const repo = await repoCode();
  const merged = await repo.code.listChanges(repo.project, { state: 'merged', base, first: MERGED_FIRST });

  return merged.flatMap((c) => (c.mergeCommitSha ? [{ number: c.number, title: c.title, mergeCommit: c.mergeCommitSha }] : []));
}

// The release of a tag ronin already pushed: its address.
export async function createRelease(release: NewRelease): Promise<string> {
  const repo = await repoCode();
  if (!repo.code.releasePublishing) throw unsupported(repo, 'publica releases');

  return (await repo.code.releasePublishing.publishRelease(repo.project, release)).url;
}

// The CI's runs of a tag, the newest first: none when the host doesn't
// run CI itself.
export async function tagRuns(tag: string): Promise<CiRun[]> {
  const repo = await repoCode();
  if (!repo.code.ci) return [];

  return repo.code.ci.runsOf(repo.project, tag);
}

// A merged pull request's description: '' when it can't be read.
export async function prBody(pr: number): Promise<string> {
  const repo = await repoCode();

  return repo.code.getChange(repo.change(pr)).then(
    (change) => change.body,
    () => '',
  );
}
