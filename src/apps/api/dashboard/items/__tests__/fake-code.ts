import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import { FakeIssues, type FakeIssuesOptions } from '@platform/integrations/fakes/issues.js';
import type { RepoIssues } from '@platform/integrations/registry/issues-of.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';
import type { FakeCodeOptions } from '@platform/integrations/fakes/code.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';

// The repo's code integration for the item's tests (#970): the fake, as
// codeOf gives it.

export function fakeRepoCode(repo: string, opts: FakeCodeOptions = {}): { fake: FakeCode; code: RepoCode } {
  const fake = new FakeCode(opts);
  const project = { repo };
  fake.world.push(project, 'main', { 'README.md': 'hola' });

  return {
    fake,
    code: { connectionId: fake.connectionId, integration: 'github', site: '', code: fake, project, change: (n) => fake.changeRef(project, n) },
  };
}

// An open PR with that number, on its own branch off main.
export async function openPr(
  fake: FakeCode,
  repo: string,
  number: number,
  branch: string,
  opts: { title?: string; body?: string; draft?: boolean; files?: Record<string, string> } = {},
): Promise<ExternalRef> {
  const project = { repo };
  fake.nextNumber = number;
  fake.world.push(project, branch, opts.files ?? { [`${branch}.txt`]: branch }, { from: 'main' });

  return fake.openChange({ project, branch, base: 'main', title: opts.title ?? `PR ${number}`, body: opts.body ?? '', ...(opts.draft ? { draft: true } : {}) });
}

// The repo's issues integration (#970): the fake, as issuesOf gives it.
// The fake numbers its works across projects, as GitHub does by repo.
export function fakeRepoIssues(repo: string, opts: FakeIssuesOptions = {}): { fake: FakeIssues; issues: RepoIssues } {
  const fake = new FakeIssues(opts);
  const project = { repo };

  return {
    fake,
    issues: { connectionId: fake.connectionId, integration: 'github', site: '', issues: fake, project, work: (n) => fake.workRef(project, n) },
  };
}

// An issue with that number. The fake numbers them one after another: the
// test sets the next one, as fake-code's openPr does with nextNumber.
export function issueNumbered(fake: FakeIssues, number: number, input: { title: string; body?: string; by?: IdentityRef | null }): ExternalRef {
  (fake as unknown as { nextId: number }).nextId = number;

  return fake.world.createWork(input);
}

// A workspace whose tracker has keys of its own (Linear): it doesn't number
// its works by repo (no workRef), so the issues people call by a number are
// the GitHub ones of the repo's code (numbered-issues.ts), which the
// registry gives for the code's connection: `github`.
export function keyedWorkspace(repo: string, code: RepoCode): { linear: RepoIssues; github: FakeIssues; resolve: (id: string) => Promise<FakeIssues> } {
  const keyed = new FakeIssues({ connectionId: 'conn-linear' });
  Object.assign(keyed, { workRef: undefined });
  const github = new FakeIssues({ connectionId: code.connectionId });

  return {
    linear: { connectionId: 'conn-linear', integration: 'linear', site: '', issues: keyed, project: { repo }, work: () => null },
    github,
    resolve: async (id) => {
      if (id !== code.connectionId) throw new Error(`no hay una conexión ${id}`);
      return github;
    },
  };
}
