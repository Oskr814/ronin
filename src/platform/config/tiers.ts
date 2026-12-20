// The three levels a task's model and effort are chosen by (#739), instead
// of one choice per task type: what each needs to think, not what it is.
//
//   fast:   a yes or no, a few lines to classify, someone waiting on the page.
//   normal: reading and writing what's already decided (a summary, data, a list).
//   deep:   reading code to decide or change it, and reviewing it.
//
// Each workspace chooses the model and effort of each one; a task type's
// own choice stays as an advanced setting, and wins.

export type Tier = 'fast' | 'normal' | 'deep';
export const TIERS: readonly Tier[] = ['fast', 'normal', 'deep'];
export const TIER_NAME: Record<Tier, string> = { fast: 'Rápido', normal: 'Normal', deep: 'Profundo' };

export const TASK_TIER: Record<string, Tier> = {
  'preview-data-delta': 'fast',
  'portal-interview': 'fast',
  // A question on lines selected in Archivos (#898): someone waits on the page.
  'pr-question': 'fast',
  'explore-feedback': 'fast',
  'explore-redo-after': 'fast',
  // Someone waiting on the page for each change (#752).
  'live-edit': 'fast',
  // A spec's prototype in HTML (#931): each change in seconds.
  'spec-prototype': 'fast',
  // The chat (#1079): each person may choose another for theirs.
  chat: 'normal',
  // What was said in a part that closed, in a few lines (#1209).
  'chat-summary': 'fast',
  'explore-inventory': 'normal',
  'prepare-preview-data': 'normal',
  'preview-seed-catalog': 'normal',
  // Reading a repo's compose files, scripts and a failed step's log into a
  // manifest that brings its app up (#925): checked by trying it.
  'preview-app-manifest': 'normal',
  'write-update': 'normal',
  'meeting-read': 'normal',
};

export const tierOf = (taskType: string): Tier => TASK_TIER[taskType] ?? 'deep';

// What a level runs with when its workspace doesn't say, after a task
// type's own default in config.ts (TASK_MODEL_DEFAULTS): fast, a mid-size
// model with little effort, as those already ran; normal and deep, the
// general, as before.
export const TIER_DEFAULTS: Record<Tier, { model?: string; effort?: string }> = {
  fast: { model: 'medium', effort: 'low' },
  normal: {},
  deep: {},
};

// With Codex (#1048): the normal level too goes with the medium size, which
// Codex runs on the account's small model (codexSizes); without it, every
// normal task ran on Codex's biggest. The deep one stays Codex's default.
export const CODEX_TIER_DEFAULTS: Record<Tier, { model?: string; effort?: string }> = {
  ...TIER_DEFAULTS,
  normal: { model: 'medium' },
};
