// The sizes of model ronin's own defaults ask for (#1048): large, medium and
// small, not one agent's names. Each agent turns them into its own: Claude
// into opus, sonnet and haiku (integrations/claude/models.ts), Codex into
// its default and the account's small model (integrations/codex/process.ts).
// What a person chooses in Ajustes is already the agent's own name, and
// goes as it is.

export const MODEL_SIZES = ['large', 'medium', 'small'] as const;
export type ModelSize = (typeof MODEL_SIZES)[number];

export const isModelSize = (value: string | undefined): value is ModelSize => (MODEL_SIZES as readonly string[]).includes(value ?? '');

// Claude's names for them, which ronin's defaults used before and a Codex
// connection's `config.models` may still say: read as the size they meant.
const LEGACY: Record<string, ModelSize> = { opus: 'large', sonnet: 'medium', haiku: 'small' };

export function sizeOf(value: string | undefined): ModelSize | undefined {
  if (isModelSize(value)) return value;

  return value ? LEGACY[value.toLowerCase()] : undefined;
}
