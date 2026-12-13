import { FakeCode, type FakeCodeOptions } from '@platform/integrations/fakes/code.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';

// The product repo in the fake code integration (#970), as codeOf gives
// it: what the tests of the exploration PR mock code-of.js with.
export function fakeRepoCode(repo: string, opts: FakeCodeOptions = {}): RepoCode & { code: FakeCode } {
  const code = new FakeCode(opts);
  const project = { repo };

  return { connectionId: code.connectionId, integration: 'fake', site: '', code, project, change: (number) => code.changeRef(project, number) };
}
