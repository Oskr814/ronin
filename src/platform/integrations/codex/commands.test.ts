import { describe, expect, it } from 'vitest';
import { readOnlyCommand } from './commands.js';

describe('a compound command the live Codex asks to run', () => {
  it('is made only of reads', () => {
    expect(readOnlyCommand('cat a.ts; rg x b.ts | head -20')).toBe(true);
    expect(readOnlyCommand('cat a.ts && tail -5 b.ts || true')).toBe(true);
    expect(readOnlyCommand('bash -lc "cat a.ts"')).toBe(false);
  });

  it('is not accepted when it writes, expands or runs something else', () => {
    for (const command of [
      'cat a.ts; rm -rf src',
      'cat a.ts && npm i',
      'cat a.ts | tee b.ts',
      'cat a.ts > b.ts',
      'cat $(rg -l x)',
      'echo `whoami`',
      'cat $HOME/.ssh/id_rsa',
      'find . -name "*.ts" -exec rm {} \;',
      'find . -delete',
      'rg x --pre "sh -c whoami"',
      'sort -o out.txt in.txt',
      'git push origin main',
      'git checkout main',
      'git -c core.pager=sh log',
      'git log --show-signature',
      'git log --ext-diff',
      'xargs rm < files',
      'FOO=bar cat a.ts',
      'cat "unclosed',
    ])
      expect(readOnlyCommand(command), command).toBe(false);
  });
});
