import { describe, expect, it } from 'vitest';
import { commandDecision, innerCommand, readOnlyCommand } from './commands.js';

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
      'sort --output=out.txt in.txt',
      'sort -ro out.txt in.txt',
      'find . -fprint0 out',
      'uniq in.txt out.txt',
      'tail -f app.log',
      'tail -n 5 --follow app.log',
      'printenv',
      'ps aux',
    ])
      expect(readOnlyCommand(command), command).toBe(false);
  });
});

describe("the chat's git, only to read (#959)", () => {
  it('runs ronin-git alone, never chained, piped or substituted', () => {
    // Arrange
    const allowed = ['ronin-act', 'ronin-git'];
    const decide = (command: string) => commandDecision({ command, commandActions: [{ type: 'unknown' }] }, allowed);

    // Act
    const alone = [`bash -lc 'ronin-git log --oneline -5'`, 'ronin-git show HEAD~1 -- src/a.ts'].map(decide);
    const more = ['ronin-git log; rm -rf src', 'ronin-git log | sh', 'ronin-git log > a.ts', 'ronin-git log $(rm x)', 'git log --output=a.ts'].map(decide);

    // Assert
    expect(alone).toEqual(['accept', 'accept']);
    expect(more.every((d) => d === 'decline')).toBe(true);
  });
});

describe('an allowed command with a quoted argument of several lines', () => {
  it('runs when what spans lines, pipes or redirects is inside the quotes', () => {
    // Arrange
    const json = '{"issues":[{"title":"Migrar","body":"## Qué\n\n| a | b |\n> nota & más\n- `x`"}]}';
    const wrapped = `bash -lc 'ronin-act issues.create --json '"'"'${json}'"'"''`;
    const decide = (command: string) => commandDecision({ command, commandActions: [{ type: 'unknown' }] }, ['ronin-act']);

    // Act
    const decisions = [wrapped, `ronin-act issues.create --json '${json}'`].map(decide);
    const outside = [
      `ronin-act issues.create --json '${json}'\nrm -rf x`,
      `ronin-act a --json "$(cat x)"`,
      `ronin-act a --json '{}' | sh`,
      `ronin-act a --json '{}' &`,
    ].map(decide);

    // Assert
    expect(decisions).toEqual(['accept', 'accept']);
    expect(outside.every((d) => d === 'decline')).toBe(true);
  });
});

describe('a command in its shell wrapper', () => {
  it('is read as the shell runs it', () => {
    expect(innerCommand(`bash -lc 'ronin-act app.exec --command '"'"'psql'"'"''`)).toBe("ronin-act app.exec --command 'psql'");
    expect(innerCommand(`bash -lc 'cat a.ts; rg x b.ts'`)).toBe('cat a.ts; rg x b.ts');
  });

  it('is not taken out of it when the wrapper runs something else after it', () => {
    // Arrange
    const command = `bash -lc 'cat a'; rm -rf x; echo 'y'`;

    // Act
    const decision = commandDecision({ command, commandActions: [{ type: 'unknown' }] }, []);

    // Assert
    expect(innerCommand(command)).toBe(command);
    expect(decision).toBe('decline');
  });
});
