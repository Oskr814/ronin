import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { killRunLeftovers, processesOfRun } from './leftovers.js';

// A /proc with what two runs started, an app's process and one that can't be read.
let dir: string;
function proc(pid: number, env: string | null) {
  mkdirSync(join(dir, String(pid)), { recursive: true });
  if (env !== null) writeFileSync(join(dir, String(pid), 'environ'), env);
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'proc-'));
  proc(10, 'PATH=/usr/bin\0RONIN_AGENT_RUN=7:run-1\0');
  proc(11, 'RONIN_AGENT_RUN=7:run-1\0HOME=/home/agent-1\0');
  proc(12, 'RONIN_AGENT_RUN=7:run-2\0');
  proc(13, 'RONIN_AGENT_RUN=7:run-1\0RONIN_APP_PROCESS=1\0');
  proc(14, null);
  writeFileSync(join(dir, 'self'), '');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('what an agent run leaves running (#1066)', () => {
  it("finds the run's processes, not another run's nor an app's", () => {
    // Act
    const found = processesOfRun('7:run-1', dir).sort();

    // Assert
    expect(found).toEqual([10, 11]);
  });

  it('kills them, and goes on past one that is gone', () => {
    // Arrange
    const signaled: number[] = [];
    const kill = (pid: number) => {
      signaled.push(pid);
      if (pid === 10) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    };

    // Act
    const killed = killRunLeftovers('7:run-1', { procDir: dir, kill });

    // Assert
    expect(signaled.sort()).toEqual([10, 11]);
    expect(killed).toEqual([11]);
  });

  it('finds nothing without a /proc', () => {
    expect(processesOfRun('7:run-1', join(dir, 'missing'))).toEqual([]);
  });
});
