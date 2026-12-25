import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// What the CI runs for a change (scripts/ci-scope.sh).
const SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'ci-scope.sh');

function scope(...files: string[]) {
  const out = execFileSync('bash', [SCRIPT], { input: files.join('\n'), encoding: 'utf8' });

  return Object.fromEntries(
    out
      .trim()
      .split('\n')
      .map((line) => line.split('=')),
  );
}

describe('scripts/ci-scope.sh', () => {
  it.each([
    ['the documentation', ['CONTRIBUTING.md', 'docs/DESIGN.md'], { format: 'false', code: 'false', backend: 'none', frontend: 'none' }],
    [
      'its site and another workflow',
      ['docs/site/astro.config.mjs', '.github/workflows/publish.yml'],
      { format: 'true', code: 'false', backend: 'none', frontend: 'none' },
    ],
    ['the dashboard', ['src/apps/dashboard/src/main.tsx', 'docs/DESIGN.md'], { format: 'true', code: 'true', backend: 'related', frontend: 'all' }],
    ['the components', ['src/ui/time.ts'], { format: 'true', code: 'true', backend: 'related', frontend: 'all' }],
    ['the server', ['src/domains/work/index.ts'], { format: 'true', code: 'true', backend: 'all', frontend: 'related' }],
    ["the agents' prompts", ['prompts/review-agents/bugs.md'], { format: 'false', code: 'true', backend: 'all', frontend: 'related' }],
    ['a dependency', ['pnpm-lock.yaml'], { format: 'true', code: 'true', backend: 'all', frontend: 'all' }],
    ['a file it does not know', ['algo-nuevo.toml'], { format: 'true', code: 'true', backend: 'all', frontend: 'related' }],
  ])('%s', (_what, files, expected) => {
    expect(scope(...files)).toEqual(expected);
  });
});
