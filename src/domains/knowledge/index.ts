// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { withCodeKnowledge } from './code.js';
export { decide, listDecisions, markApplied, undecide } from './decisions.js';
export { knowledgeForRun, knowledgeLine, parseLearned, saveLearned, saveResolved } from './knowledge.js';
export type { FindingDecision, KnowledgeForRun, Learned } from './types.js';
