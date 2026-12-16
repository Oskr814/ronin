import { readFile, writeFile } from 'node:fs/promises';
import { isModelSize, type ModelSize } from '@platform/config/model-size.js';

// What --model gets for a size of ronin's defaults (#1048): Claude's aliases.
// Any other value is already Claude's (an alias or a full id) and goes as it is.
const CLAUDE_SIZES: Record<ModelSize, string> = { large: 'opus', medium: 'sonnet', small: 'haiku' };

export function claudeModel(model: string): string;
export function claudeModel(model: string | undefined): string | undefined;
export function claudeModel(model: string | undefined): string | undefined {
  return isModelSize(model) ? CLAUDE_SIZES[model] : model;
}

// The subagents' file of a run (--agents), with each one's size in Claude's
// names: written by ronin for this run, rewritten in place.
export async function claudeSubagentModels(file: string): Promise<void> {
  // One that can't be read goes as it is: claude says what's wrong with it.
  const defs = await readFile(file, 'utf8').then(
    (text) => JSON.parse(text) as Record<string, { model?: string }>,
    () => null,
  );
  if (!defs) return;

  const sized = Object.values(defs).filter((def) => isModelSize(def.model));
  if (!sized.length) return;

  for (const def of sized) def.model = claudeModel(def.model);
  await writeFile(file, JSON.stringify(defs));
}
