// ronin's levels (#1137): what a task needs to think, the same for every
// agent. Each agent account maps them to one of its models, with its
// effort (agent_levels), as a tracker's statuses are mapped to ronin's.
// A workspace runs every task with its default level, except the tasks it
// gives another one (task_levels) and those ronin gives one itself
// (RONIN_TASK_LEVELS), which it can change or take away.
//
//   fast:     a short answer, someone waiting on the page.
//   balanced: the everyday work.
//   advanced: hard code, design decisions.
//   ultra:    the hardest; spends a lot of quota.

export type Level = 'fast' | 'balanced' | 'advanced' | 'ultra';
export const LEVELS: readonly Level[] = ['fast', 'balanced', 'advanced', 'ultra'];
export const LEVEL_NAME: Record<Level, string> = { fast: 'Rápido', balanced: 'Equilibrado', advanced: 'Avanzado', ultra: 'Ultra' };

// The ones an account has to map before ronin takes work with it. Ultra is
// only used when someone chooses it, so it can stay unmapped.
export const REQUIRED_LEVELS: readonly Level[] = ['fast', 'balanced', 'advanced'];

// A workspace's level when it hasn't chosen one.
export const DEFAULT_LEVEL: Level = 'balanced';

export const isLevel = (value: unknown): value is Level => typeof value === 'string' && (LEVELS as readonly string[]).includes(value);

// A level's model and effort in one account.
export interface LevelModel {
  model: string;
  effort?: string;
}

export type LevelMap = Partial<Record<Level, LevelModel>>;

// The tasks ronin runs with a level of its own: shown in each workspace as
// «de ronin», which may change it or take it away.
export const RONIN_TASK_LEVELS: Record<string, Level> = {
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
  // What was said in a part that closed, in a few lines (#1209).
  'chat-summary': 'fast',
  // Which of what people asked was a problem (#1341): a few lines to sort.
  'review-asks': 'fast',
  // Someone waits on the page, and it always goes at low effort (domains/report/propose.ts).
  'report-error': 'fast',
  // The chat (#1079): each person may choose another for theirs.
  chat: 'balanced',
  'explore-inventory': 'balanced',
  'prepare-preview-data': 'balanced',
  'preview-seed-catalog': 'balanced',
  // Reading a repo's compose files, scripts and a failed step's log into a
  // manifest that brings its app up (#925): checked by trying it.
  'preview-app-manifest': 'balanced',
  'write-update': 'balanced',
  'meeting-read': 'balanced',
  // Measured with made-up epics (#1146): right, and in under half a minute.
  'order-issues': 'balanced',
};

// What a level runs with in an account that hasn't mapped it: ronin's
// sizes, which each agent names (model-size.ts). Only while an account
// isn't set up; the page of the agent says so.
export const LEVEL_SIZES: Record<Level, LevelModel> = {
  fast: { model: 'medium', effort: 'low' },
  balanced: { model: 'medium', effort: 'medium' },
  advanced: { model: 'large', effort: 'high' },
  ultra: { model: 'large', effort: 'high' },
};

// A task's level in a workspace: its exception, if the workspace gave it
// one (null: it took ronin's away), else ronin's, else the workspace's.
export function levelOfTask(task: string, own: Record<string, Level | null> | undefined, workspace: Level = DEFAULT_LEVEL): Level {
  if (own && Object.hasOwn(own, task)) return own[task] ?? workspace;

  return RONIN_TASK_LEVELS[task] ?? workspace;
}

// A level's model in an account: its own; an unmapped ultra, advanced's.
export function modelOfLevel(level: Level, map: LevelMap | undefined): LevelModel {
  return map?.[level] ?? (level === 'ultra' ? map?.advanced : undefined) ?? LEVEL_SIZES[level];
}

// The required levels an account hasn't mapped.
export const missingLevels = (map: LevelMap | undefined): Level[] => REQUIRED_LEVELS.filter((level) => !map?.[level]);
