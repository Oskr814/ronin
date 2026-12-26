import { join } from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import type { Db } from '../db/db.js';
import { fenceBlock } from './prompts.js';

// ronin's skills, seen and adjusted per workspace (#739). The behavior of
// each task is its skill (plugin/skills, #257); this says which task uses
// which, reads them for the dashboard, and keeps what a workspace adds to
// one: instructions appended to the skill (or to every run, '*'), with
// every version, so the skill itself never forks and keeps coming with
// each version of ronin.

// The skill each task type's prompt names first.
export const TASK_SKILL: Record<string, string> = {
  plan: 'plan-slices',
  'implement-slice': 'implement',
  'fix-issue': 'implement',
  'write-spec': 'write-spec',
  'fix-findings': 'fix-findings',
  'review-pr': 'review-pr',
  spike: 'spike',
  'issue-prototype': 'prototype',
  'spec-prototype': 'spec-prototype',
  'resolve-conflicts': 'resolve-conflicts',
  'explore-inventory': 'explore',
  'explore-focus': 'explore',
  'explore-function': 'explore',
  'explore-evaluate': 'explore',
  'explore-feedback': 'explore',
  'explore-redo-after': 'explore',
  'prepare-preview-data': 'prepare-data',
  'preview-seed-catalog': 'prepare-data',
  'preview-data-delta': 'prepare-data',
  'preview-app-manifest': 'app-manifest',
  'portal-request': 'read-request',
  'portal-interview': 'read-request',
  'portal-prototype': 'prototype',
  'portal-reproduce': 'reproduce-error',
  'write-update': 'write-update',
  'meeting-read': 'read-meeting',
  'order-issues': 'order-issues',
  'pr-question': 'present-pr',
  improve: 'improve',
  'live-edit': 'live-edit',
};

// Task types whose prompt names no skill: the chat with ronin (#1079) uses
// the one each message asks for, if any; its summary of a part that closed (#1209), none,
// nor reading what was asked on a merged pull request (#1341), nor
// completing the report of an error.
export const NO_SKILL_TASKS: readonly string[] = ['chat', 'chat-summary', 'review-asks', 'report-error'];

// What every run carries, whatever its skill.
export const ALL_RUNS = '*';

// How the dashboard groups them: by the flow they're part of.
export const SKILL_FLOWS: Array<[string, string[]]> = [
  ['Pedidos del portal', ['read-request', 'prototype', 'reproduce-error']],
  ['Issues', ['order-issues', 'plan-slices', 'implement', 'write-spec', 'spec-prototype', 'spike', 'fix-ci', 'resolve-conflicts', 'open-issue']],
  ['Reviews', ['review-pr', 'fix-findings', 'present-pr']],
  ['Previews y exploración', ['prepare-data', 'app-manifest', 'live-edit', 'explore']],
  ['Lo demás', ['write-update', 'read-meeting', 'code-knowledge', 'improve']],
];

export interface SkillDoc {
  name: string;
  description: string;
  body: string;
  tasks: string[];
}

export function parseSkill(raw: string, fallbackName: string): Omit<SkillDoc, 'tasks'> {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
  const front = match?.[1] ?? '';
  const field = (key: string) => new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(front)?.[1]?.trim() ?? '';

  return { name: field('name') || fallbackName, description: field('description'), body: (match?.[2] ?? raw).trim() };
}

export async function readSkills(pluginDir: string): Promise<SkillDoc[]> {
  const dir = join(pluginDir, 'skills');
  const names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  const docs = await Promise.all(
    names.map(async (name) => {
      const raw = await readFile(join(dir, name, 'SKILL.md'), 'utf8').catch(() => null);
      if (raw === null) return null;
      const doc = parseSkill(raw, name);

      return { ...doc, tasks: Object.entries(TASK_SKILL).flatMap(([task, skill]) => (skill === doc.name ? [task] : [])) };
    }),
  );

  return docs.filter((d): d is SkillDoc => d !== null).sort((a, b) => a.name.localeCompare(b.name));
}

export interface SkillInstruction {
  workspace: string;
  skill: string;
  version: number;
  text: string;
  by: string;
  at: string;
}

export const MAX_INSTRUCTION = 8000;

const toInstruction = (r: { workspace: string; skill: string; version: number; text: string; by: string; at: Date | string }): SkillInstruction => ({
  ...r,
  at: new Date(r.at).toISOString(),
});

// The latest version of each skill's instructions in a workspace, the
// removed ones (empty) left out.
export async function currentInstructions(db: Db, workspace: string): Promise<SkillInstruction[]> {
  const rows = await db.selectFrom('skill_instructions').selectAll().where('workspace', '=', workspace).orderBy('skill').orderBy('version', 'desc').execute();
  const latest = new Map<string, SkillInstruction>();
  for (const r of rows) if (!latest.has(r.skill)) latest.set(r.skill, toInstruction(r));

  return [...latest.values()].filter((i) => i.text.trim() !== '');
}

export async function instructionHistory(db: Db, workspace: string): Promise<SkillInstruction[]> {
  const rows = await db.selectFrom('skill_instructions').selectAll().where('workspace', '=', workspace).orderBy('skill').orderBy('version', 'desc').execute();

  return rows.map(toInstruction);
}

// A new version; the same text as the current one adds none.
export async function saveInstruction(db: Db, input: { workspace: string; skill: string; text: string; by: string }): Promise<SkillInstruction | null> {
  const text = input.text.trim().slice(0, MAX_INSTRUCTION);

  return db.transaction().execute(async (trx) => {
    const last = await trx
      .selectFrom('skill_instructions')
      .selectAll()
      .where('workspace', '=', input.workspace)
      .where('skill', '=', input.skill)
      .orderBy('version', 'desc')
      .forUpdate()
      .executeTakeFirst();
    if ((last?.text ?? '') === text) return null;
    const row = await trx
      .insertInto('skill_instructions')
      .values({ workspace: input.workspace, skill: input.skill, version: (last?.version ?? 0) + 1, text, by: input.by })
      .returningAll()
      .executeTakeFirstOrThrow();

    return toInstruction(row);
  });
}

// What a run of `taskType` adds to its prompt: the workspace's instructions
// for its skill and for every run, and which versions it used.
export function instructionsFor(taskType: string, current: SkillInstruction[]): { line: string; used: Array<{ skill: string; version: number }> } {
  const skill = TASK_SKILL[taskType];
  const mine = current.filter((i) => i.skill === ALL_RUNS || (skill !== undefined && i.skill === skill));
  if (!mine.length) return { line: '', used: [] };
  const text = mine.map((i) => (i.skill === ALL_RUNS ? `Para todas las corridas:\n${i.text}` : `Para la skill ${i.skill}:\n${i.text}`)).join('\n\n');

  return {
    line: `Las indicaciones de este workspace, que su equipo escribió para ajustar la skill: síguelas junto a ella; si una contradice la skill, manda la indicación. ${fenceBlock('WORKSPACE_INSTRUCTIONS', text)}`,
    used: mine.map((i) => ({ skill: i.skill, version: i.version })),
  };
}
