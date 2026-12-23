import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// With real users and permissions, which the tests that mock the host can't
// see (#1300): needs Linux and root, its own or sudo's without a password.
const isRoot = process.getuid?.() === 0;

function canBeRoot(): boolean {
  if (process.platform !== 'linux' || !existsSync('/usr/bin/setpriv')) return false;
  if (isRoot) return true;
  try {
    execFileSync('sudo', ['-n', 'true'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!canBeRoot())("a step's process, as the agent's user", () => {
  it('starts in its checkout with variables, and the agents cannot read them', () => {
    // Arrange
    const run = [process.execPath, '--import', 'tsx', join(import.meta.dirname, 'step-user.fixture.ts')];
    const [file, ...args] = isRoot ? run : ['sudo', '-n', '-E', ...run];

    // Act
    const { plain, apart } = JSON.parse(
      execFileSync(file!, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
        .trim()
        .split('\n')
        .at(-1)!,
    );

    // Assert: without variables the agent reads it, so the check can tell.
    expect(plain.alive).toBe(true);
    expect(plain.read).toContain('TOKEN=');
    expect(apart.alive).toBe(true);
    expect(apart.log).toContain("arranca: un 'valor'\ncon $HOME 61001 81001 81001 61002");
    expect(apart.read).toContain('Permission denied');
  }, 30_000);
});
