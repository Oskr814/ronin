import { readFileSync } from 'node:fs';

// The demo's script (demo/agent-script.json): what the scripted claude writes
// for each skill. Read from the package, not from the environment: a run's
// environment is sealed. This file is six levels below the root, in src/ and
// in dist/ alike.

export interface SkillScript {
  files?: Record<string, string>;
  title?: string;
  body?: string;
  summary?: string;
  reply?: string;
  // The spec's sections, one per turn of its conversation (live.ts).
  sections?: SpecSection[];
}

export interface SpecSection {
  title: string;
  body: string;
  reply?: string;
  // The answers it suggests to its question; the first one, recommended.
  suggestions?: string[];
}

export type AgentScript = Record<string, SkillScript>;

const SCRIPT = new URL('../../../../../../demo/agent-script.json', import.meta.url);

export function loadScript(): AgentScript {
  return JSON.parse(readFileSync(SCRIPT, 'utf8')) as AgentScript;
}

// What a text of the script can say about its run.
export interface ScriptVars {
  branch: string;
  issue: string;
}

export function fill(text: string, vars: ScriptVars): string {
  return text.replaceAll('{branch}', vars.branch).replaceAll('{issue}', vars.issue);
}

// The issue's number in its branch: ronin/7/slice-1 and ronin/issue-7 are
// both for 7. Empty for a branch without one.
export function issueOf(branch: string): string {
  return /(\d+)(?=\/|$)/.exec(branch)?.[1] ?? '';
}
