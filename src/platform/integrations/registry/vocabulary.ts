import type { ProjectKind } from '../contract/projects.js';

// How each integration names what it holds (#611): a change of code is a
// pull request on GitHub and a merge request on GitLab; an issue is an issue
// on GitHub and Linear, an «incidencia» on Jira. What a person reads names
// them as their integration does, never written by hand, so a new
// integration changes no text. Where there's no integration to ask (a page
// that mixes workspaces, the general documentation), the model's own words:
// a change, an issue.

export interface Term {
  // Singular and plural, lowercase: «pull request», «pull requests».
  one: string;
  many: string;
  // Its article: «el pull request», «la incidencia».
  article: 'el' | 'la';
  // What goes before its number: «#12» on GitHub, «!12» on GitLab; none
  // where the key says it all (ENG-12).
  prefix: string;
  // An issue's, where the tracker has keys of its own (Linear, JIRA): what
  // goes before the number of an issue numbered by repo, which is the code
  // host's (numbered-issues.ts: #26 on GitHub). Without it, `prefix`.
  numbered?: string;
}

export interface Vocabulary {
  change: Term;
  issue: Term;
}

const ISSUE: Term = { one: 'issue', many: 'issues', article: 'el', prefix: '#' };

export const NEUTRAL_VOCABULARY: Vocabulary = {
  change: { one: 'cambio', many: 'cambios', article: 'el', prefix: '#' },
  issue: ISSUE,
};

// By the integration's name (connections.integration): what holds code
// names the change, what holds issues names the issue.
const CHANGES: Record<string, Term> = {
  github: { one: 'pull request', many: 'pull requests', article: 'el', prefix: '#' },
  gitlab: { one: 'merge request', many: 'merge requests', article: 'el', prefix: '!' },
};
const ISSUES: Record<string, Term> = {
  github: ISSUE,
  gitlab: ISSUE,
  linear: { ...ISSUE, prefix: '' },
  jira: { one: 'incidencia', many: 'incidencias', article: 'la', prefix: '' },
};

// What groups issues (#954, contract/projects.ts), as each tracker calls
// it: JIRA's epic, Linear's project, GitHub's milestone or parent issue.
export const PROJECT_TERMS: Record<ProjectKind, Term> = {
  epic: { one: 'épico', many: 'épicos', article: 'el', prefix: '' },
  project: { one: 'proyecto', many: 'proyectos', article: 'el', prefix: '' },
  milestone: { one: 'milestone', many: 'milestones', article: 'el', prefix: '' },
  parent: { one: 'issue padre', many: 'issues padre', article: 'el', prefix: '#' },
};

// Each integration by the name people know it by.
export const INTEGRATION_NAMES: Record<string, string> = { github: 'GitHub', gitlab: 'GitLab', linear: 'Linear', jira: 'JIRA' };

// The words of a repo whose code is in `code` and whose issues are in
// `issues` (two integrations' names); what neither knows, the model's.
export function vocabularyOf(code: string | null | undefined, issues: string | null | undefined): Vocabulary {
  const issue = (issues && ISSUES[issues]) || NEUTRAL_VOCABULARY.issue;
  // A tracker that doesn't number by repo: the issues people call by a
  // number are the code host's, and say its prefix.
  const host = code ? ISSUES[code] : undefined;

  return {
    change: (code && CHANGES[code]) || NEUTRAL_VOCABULARY.change,
    issue: issue.prefix === '' && host?.prefix ? { ...issue, numbered: host.prefix } : issue,
  };
}

// GitHub's, the only code host for now.
export const GITHUB_VOCABULARY = vocabularyOf('github', 'github');
