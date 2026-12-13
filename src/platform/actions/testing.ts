import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';

// What codeOf gives for a repo, around a code integration (the fake, in the
// tests of what ronin writes as itself: ronin-writes.ts).
export function repoCodeOf(code: CodeIntegration, repo: string): RepoCode {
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
