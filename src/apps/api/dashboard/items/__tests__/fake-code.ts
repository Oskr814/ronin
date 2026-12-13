import type { ExternalRef } from '@platform/integrations/contract/common.js';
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
