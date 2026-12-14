import type { RepoCode } from '@platform/integrations/registry/code-of.js';
import type { FakeCode } from '@platform/integrations/fakes/code.js';

// The repo's code integration in the portal's tests (#970): the fake code
// host, as codeOf gives it. `pr` opens a pull request with that number
// (the fake numbers issues and changes together), touching `files`.

export function repoCodeOf(code: FakeCode, repo: string): RepoCode {
  const project = { repo };

  return { connectionId: code.connectionId, integration: 'github', site: '', code, project, change: (n) => code.changeRef(project, n) };
}

export async function pr(code: FakeCode, repo: string, number: number, files: Record<string, string> = { 'README.md': 'cambio' }): Promise<void> {
  const project = { repo };
  if (!code.headOf(repo, 'main')) code.world.push(project, 'main', { 'README.md': 'base' });
  while (code.nextNumber < number) code.world.issue();

  code.world.push(project, `ronin/${number}`, files, { from: 'main' });
  await code.openChange({ project, branch: `ronin/${number}`, base: 'main', title: `Cambio ${number}`, body: '' });
}
