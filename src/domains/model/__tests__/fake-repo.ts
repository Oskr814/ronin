import { FakeCode, type FakeCodeOptions } from '@platform/integrations/fakes/code.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';

// The active repo's code integration as the fake (integrations/fakes/), for
// the tests that mock codeOf: `vi.mock('@platform/integrations/registry/code-of.js',
// () => ({ codeOf: async () => repo.code }))`.

export interface FakeRepo extends RepoCode {
  code: FakeCode;
  // A pull request of `branch` into `base`, with these files changed, and
  // the number it took.
  open(input: {
    branch: string;
    base?: string;
    files?: Record<string, string>;
    title?: string;
    body?: string;
    draft?: boolean;
    number?: number;
  }): Promise<ExternalRef>;
}

export function fakeRepo(repo: string, opts: FakeCodeOptions = {}): FakeRepo {
  const code = new FakeCode({ connectionId: 'conn-github', ...opts });
  const project = { repo };
  code.world.push(project, 'main', { 'README.md': 'ronin' });

  return {
    connectionId: code.connectionId,
    integration: 'github',
    site: '',
    code,
    project,
    change: (number) => code.changeRef(project, number),
    async open(input) {
      const base = input.base ?? 'main';
      code.world.push(project, input.branch, input.files ?? { [`${input.branch}.md`]: 'cambio' }, { from: base });
      if (input.number !== undefined) code.nextNumber = input.number;

      return code.openChange({ project, branch: input.branch, base, title: input.title ?? 'Un cambio', body: input.body ?? '', draft: input.draft ?? false });
    },
  };
}
