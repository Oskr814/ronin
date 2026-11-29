import { activeRepo } from '../agents/repo-context.js';
import { gh } from './gh-call.js';

export interface Release {
  tagName: string;
  name: string;
  url: string;
  publishedAt: string;
  isDraft: boolean;
  isPrerelease: boolean;
}

interface RawRelease {
  tagName: string;
  name: string;
  publishedAt: string;
  isDraft: boolean;
  isPrerelease: boolean;
}

// Used by the deploys (pendingChanges, recordFoundReleases) — deliberately
// not filtered here (drafts, pre-releases) so this stays a thin, testable
// wrapper around the raw listing, same split as every other list* function
// in this file. `gh release list --json` has no `url` field (unlike `gh pr
// list`), so it's built by hand — GitHub's release URLs always follow this
// exact shape.
export async function listReleases(): Promise<Release[]> {
  const stdout = await gh(['release', 'list', '--json', 'tagName,name,publishedAt,isDraft,isPrerelease']);
  const raw = JSON.parse(stdout) as RawRelease[];
  return raw.map((r) => ({ ...r, url: `https://github.com/${activeRepo().productRepo}/releases/tag/${r.tagName}` }));
}

// A deploy (#158, deploy/): the release of a tag ronin already pushed
// (--verify-tag: never one gh would create from the default branch on its
// own). The repo's workflow runs on the tag or on the release.
export async function createRelease(opts: { tag: string; title: string; notes: string; prerelease: boolean }): Promise<string> {
  const stdout = await gh([
    'release',
    'create',
    opts.tag,
    '--verify-tag',
    '--title',
    opts.title,
    '--notes',
    opts.notes,
    ...(opts.prerelease ? ['--prerelease'] : []),
  ]);
  return stdout.trim().split('\n').at(-1) ?? '';
}

// The PRs merged into `base`, newest first, with the commit their merge
// left on it (a merge commit or the squash): what a deploy carries, by PR
// (#158), in a repo whose merge commits don't name their PR.
export async function listMergedPrs(base: string): Promise<Array<{ number: number; title: string; mergeCommit: string }>> {
  const stdout = await gh(['pr', 'list', '--state', 'merged', '--base', base, '--limit', '100', '--json', 'number,title,mergeCommit']);
  return (JSON.parse(stdout) as Array<{ number: number; title: string; mergeCommit: { oid: string } | null }>).flatMap((p) =>
    p.mergeCommit ? [{ number: p.number, title: p.title, mergeCommit: p.mergeCommit.oid }] : [],
  );
}

export interface WorkflowRun {
  databaseId: number;
  workflowName: string;
  status: string;
  conclusion: string;
  event: string;
  url: string;
  headSha: string;
}

// The workflow runs a tag set off: GitHub names a tag's (pushed, or
// released) runs after the tag, as it names a branch's.
export async function listTagRuns(tag: string): Promise<WorkflowRun[]> {
  const stdout = await gh(['run', 'list', '--branch', tag, '--limit', '20', '--json', 'databaseId,workflowName,status,conclusion,event,url,headSha']);
  return JSON.parse(stdout) as WorkflowRun[];
}

// Exploration's weekly PR (domains/explorations/pr.ts) — see docs/DESIGN.md §11.7.
