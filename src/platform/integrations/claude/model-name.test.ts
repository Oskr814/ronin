import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeModel, claudeSubagentModels } from './model-name.js';

let dir: string | null = null;

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

describe('claudeModel (#1048)', () => {
  it("turns ronin's sizes into Claude's aliases, and leaves Claude's own names as they are", () => {
    // Act
    const sizes = ['large', 'medium', 'small'].map((m) => claudeModel(m));
    const own = ['opus', 'claude-sonnet-9', undefined].map((m) => claudeModel(m));

    // Assert
    expect(sizes).toEqual(['opus', 'sonnet', 'haiku']);
    expect(own).toEqual(['opus', 'claude-sonnet-9', undefined]);
  });
});

describe('claudeSubagentModels (#1048)', () => {
  it("rewrites the run's subagents with Claude's names, and leaves a file it can't read", async () => {
    // Arrange
    dir = await mkdtemp(join(tmpdir(), 'ronin-agents-'));
    const file = join(dir, 'agents.json');
    await writeFile(file, JSON.stringify({ revisor: { model: 'medium', prompt: 'x' }, otro: { prompt: 'y' } }));

    // Act
    await claudeSubagentModels(file);
    await claudeSubagentModels(join(dir, 'no-existe.json'));

    // Assert
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ revisor: { model: 'sonnet', prompt: 'x' }, otro: { prompt: 'y' } });
  });
});
