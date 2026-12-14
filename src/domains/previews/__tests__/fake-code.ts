import type { FakeCode } from '@platform/integrations/fakes/code.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';

// What codeOf gives for a repo, over a fake code host: for the tests that
// mock code-of.js with it.
export function fakeRepoCode(code: FakeCode, repo: string): RepoCode {
  const project = { repo };

  return {
    connectionId: code.connectionId,
    integration: 'github',
    site: '',
    code,
    project,
    change: (number) => code.changeRef(project, number),
  };
}

// An open change from `branch` on `number`, its head the sha it returns.
export async function openFakeChange(code: FakeCode, repo: string, number: number, branch = `feature-${number}`): Promise<string> {
  const project = { repo };
  code.world.push(project, 'main');
  const sha = code.world.push(project, branch, { [`${branch}.txt`]: branch });
  code.nextNumber = number;
  await code.openChange({ project, branch, base: 'main', title: `Cambio ${number}`, body: '' });

  return sha;
}
