import { describe, expect, it } from 'vitest';
import { editedPath, liveEnv, stepLine } from './claude.js';

describe("the live agent's steps", () => {
  const cwd = '/work/preview-pr-128';

  it('says each step in the words the chat shows, with paths of the checkout', () => {
    expect(stepLine('Read', { file_path: `${cwd}/src/app.css` }, cwd)).toBe('Leyó src/app.css');
    expect(stepLine('Edit', { file_path: 'src/app.css' }, cwd)).toBe('Editó src/app.css');
    expect(stepLine('Grep', { pattern: 'filtrar', path: cwd }, cwd)).toBe('Buscó «filtrar»');
    expect(stepLine('Grep', { pattern: 'filtrar', path: `${cwd}/src` }, cwd)).toBe('Buscó «filtrar» en src');
    expect(stepLine('Glob', { pattern: '**/*.tsx' }, cwd)).toBe('Buscó archivos «**/*.tsx»');
    expect(stepLine('TodoWrite', {}, cwd)).toBeNull();
  });

  it('tells the files it writes from the ones it reads, inside the checkout only', () => {
    expect(editedPath('Edit', { file_path: `${cwd}/src/app.css` }, cwd)).toBe('src/app.css');
    expect(editedPath('Write', { file_path: 'src/New.tsx' }, cwd)).toBe('src/New.tsx');
    expect(editedPath('Read', { file_path: `${cwd}/src/app.css` }, cwd)).toBeNull();
    expect(editedPath('Write', { file_path: '/etc/hosts' }, cwd)).toBeNull();
  });
});

describe("the live agent's environment", () => {
  it("is sealed, and marked as an app's process so the runner's drain doesn't wait for it", () => {
    const env = liveEnv({ PATH: '/bin', RONIN_GITHUB_TOKEN: 'secreto', DATABASE_URL: 'postgres://x' }, { home: '/home/agent-3' });

    expect(env).toMatchObject({ PATH: '/bin', HOME: '/home/agent-3', RONIN_APP_PROCESS: '1' });
    expect(env.RONIN_GITHUB_TOKEN).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
  });
});
