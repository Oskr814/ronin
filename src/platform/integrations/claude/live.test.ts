import { describe, expect, it } from 'vitest';
import { textStep } from '@platform/agents/live-steps.js';
import { editedPaths, failedCommandSteps, liveArgs, liveEnv, stepLine } from './live.js';

describe("the live agent's steps", () => {
  const cwd = '/work/preview-pr-128';

  it('says each step in the words the chat shows, with paths of the checkout', () => {
    expect(stepLine('Read', { file_path: `${cwd}/src/app.css` }, cwd)).toBe('Leyó src/app.css');
    expect(stepLine('Edit', { file_path: 'src/app.css' }, cwd)).toBe('Editó src/app.css');
    expect(stepLine('WebSearch', { query: 'zod v4' }, cwd)).toBe('Buscó en internet «zod v4»');
    expect(stepLine('WebFetch', { url: 'https://zod.dev' }, cwd)).toBe('Leyó https://zod.dev');
    expect(stepLine('Grep', { pattern: 'filtrar', path: cwd }, cwd)).toBe('Buscó «filtrar»');
    expect(stepLine('Grep', { pattern: 'filtrar', path: `${cwd}/src` }, cwd)).toBe('Buscó «filtrar» en src');
    expect(stepLine('Glob', { pattern: '**/*.tsx' }, cwd)).toBe('Buscó archivos «**/*.tsx»');
    expect(stepLine('Bash', { command: "ronin-act app.exec --service db --command 'psql'" }, cwd)).toBe('Corrió un comando en la preview');
    expect(stepLine('Bash', { command: 'ronin-git log --oneline -5' }, cwd)).toBe('Corrió «ronin-git log --oneline -5»');
    expect(stepLine('TodoWrite', {}, cwd)).toBeNull();
  });

  it('says which command failed and the last line it wrote, once per call (#1124)', () => {
    // Arrange
    const commands = new Map([
      ['t1', 'ronin-act read.item --item SAN-39'],
      ['t2', 'ronin-git log -1'],
    ]);
    const content = [
      { type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'Exit code 127\n/bin/bash: line 1: ronin-act: command not found' },
      { type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'abc123 Suma el envío' }] },
      { type: 'tool_result', tool_use_id: 'read-1', is_error: true, content: 'No existe' },
    ];

    // Act
    const steps = failedCommandSteps(content, commands);
    const again = failedCommandSteps(content, commands);

    // Assert
    expect(steps).toEqual(['Falló «ronin-act read.item --item SAN-39»: /bin/bash: line 1: ronin-act: command not found']);
    expect(again).toEqual([]);
    expect(commands.size).toBe(0);
  });

  it('says nothing of what ronin notes for itself, done or failed (#1143)', () => {
    // Arrange
    const command = "ronin-act gap.note --asked 'Manda un correo' --why no-action";
    const result = [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'ronin-act: why: Invalid option' }];

    // Act
    const ran = stepLine('Bash', { command }, cwd);
    const failed = failedCommandSteps(result, new Map([['t1', command]]));

    // Assert
    expect(ran).toBeNull();
    expect(failed).toEqual([]);
  });

  it('tells the files it writes from the ones it reads, inside the checkout only', () => {
    expect(editedPaths('Edit', { file_path: `${cwd}/src/app.css` }, cwd)).toEqual(['src/app.css']);
    expect(editedPaths('Write', { file_path: 'src/New.tsx' }, cwd)).toEqual(['src/New.tsx']);
    expect(editedPaths('Read', { file_path: `${cwd}/src/app.css` }, cwd)).toEqual([]);
    expect(editedPaths('Write', { file_path: '/etc/hosts' }, cwd)).toEqual([]);
  });

  it('counts the files it deletes with git rm, and no other command', () => {
    expect(editedPaths('Bash', { command: 'git rm -q -- src/old.ts "docs/a b.md"' }, cwd)).toEqual(['src/old.ts', 'docs/a b.md']);
    expect(editedPaths('Bash', { command: `git rm -r ${cwd}/db/migrations/1-seed.ts` }, cwd)).toEqual(['db/migrations/1-seed.ts']);
    expect(editedPaths('Bash', { command: 'git rm ../outside.ts' }, cwd)).toEqual([]);
    expect(editedPaths('Bash', { command: 'pnpm --filter api run build' }, cwd)).toEqual([]);
  });
});

describe("the live agent's environment", () => {
  it("is sealed, and marked as an app's process so the runner's drain doesn't wait for it", () => {
    const env = liveEnv({ PATH: '/bin', RONIN_GITHUB_TOKEN: 'secreto', DATABASE_URL: 'postgres://x' }, { home: '/home/agent-3' });

    expect(env).toMatchObject({ PATH: '/bin', HOME: '/home/agent-3', RONIN_APP_PROCESS: '1' });
    expect(env.RONIN_GITHUB_TOKEN).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
  });

  it('adds what it is given, like the actions URL', () => {
    // Act
    const env = liveEnv({ PATH: '/usr/bin' }, null, { RONIN_ACTIONS_URL: 'http://127.0.0.1:1' });

    // Assert
    expect(env.RONIN_ACTIONS_URL).toBe('http://127.0.0.1:1');
  });
});

describe("the live agent's command line", () => {
  it('reads only, with access to read, and goes on with the session it resumes', () => {
    // Arrange
    const opts = { pluginDir: '/plugin', access: 'read' as const, resume: 'a1b2' };

    // Act
    const args = liveArgs(opts);

    // Assert
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Glob,Grep,Skill');
    expect(args.slice(-2)).toEqual(['--resume', 'a1b2']);
  });

  it('runs on a copy of the session it goes on from', () => {
    // Act
    const forked = liveArgs({ pluginDir: '/p', access: 'read', resume: 'ses-1', fork: true });
    const resumed = liveArgs({ pluginDir: '/p', access: 'read', resume: 'ses-1' });

    // Assert
    expect(forked.join(' ')).toContain('--resume ses-1 --fork-session');
    expect(resumed).not.toContain('--fork-session');
  });

  it('starts a new session without one to resume, able to edit', () => {
    // Act
    const args = liveArgs({ pluginDir: '/plugin', access: 'edit' });

    // Assert
    expect(args).not.toContain('--resume');
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Edit,Write,Glob,Grep,Skill');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('bypassPermissions');
  });

  it('runs only the commands it is given, refusing the rest', () => {
    // Act
    const args = liveArgs({ pluginDir: '/plugin', access: 'edit', commands: ['ronin-act'] });

    // Assert
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Edit,Write,Glob,Grep,Skill,Bash');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('Read,Edit,Write,Glob,Grep,Skill,Bash(ronin-act *)');
  });

  it('searches the web and reads a page of it when it may', () => {
    // Act
    const args = liveArgs({ pluginDir: '/plugin', access: 'read', commands: ['ronin-act'], web: true });

    // Assert
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Glob,Grep,Skill,WebSearch,WebFetch,Bash');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('Read,Glob,Grep,Skill,WebSearch,WebFetch,Bash(ronin-act *)');
  });

  it("gives the chat's Preguntar its actions and git only to read, and nothing to write (#959)", () => {
    // Act
    const args = liveArgs({ pluginDir: '/plugin', access: 'read', commands: ['ronin-act', 'ronin-git'] });

    // Assert
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Glob,Grep,Skill,Bash');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('Read,Glob,Grep,Skill,Bash(ronin-act *),Bash(ronin-git *)');
  });
});

describe('what the agent says between steps (#772)', () => {
  it('is its first line, without Markdown, and short', () => {
    // Act
    const said = textStep('**Voy a revisar** los índices.\n\nDespués el diagrama.');
    const long = textStep('x'.repeat(200));

    // Assert
    expect(said).toBe('Voy a revisar los índices.');
    expect(long).toHaveLength(140);
    expect(textStep('  \n')).toBeNull();
  });
});
