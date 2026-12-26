import type { Level } from './levels.js';

// Which model each level could be, by its name (#1438): a proposal to look
// over when the account has none chosen. Only the agent's own families are
// known; any other name proposes nothing.
const FAMILIES: Record<string, Array<[Level, RegExp]>> = {
  claude: [
    ['fast', /haiku/],
    ['balanced', /sonnet/],
    ['advanced', /opus/],
  ],
  codex: [
    ['fast', /gpt-.*(mini|nano)/],
    ['balanced', /gpt-\d+(\.\d+)*$/],
    ['advanced', /gpt-[\d.]+-(codex|pro)(-max)?$/],
  ],
};

export function proposeLevels(integration: string, models: readonly string[]): Partial<Record<Level, string>> {
  // The newest of each family: gpt-5.10 is after gpt-5.9.
  const newest = [...models].sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  const found = (FAMILIES[integration] ?? []).flatMap(([level, name]) => {
    const model = newest.find((m) => name.test(m.toLowerCase()));

    return model ? [[level, model] as const] : [];
  });

  return Object.fromEntries(found);
}
