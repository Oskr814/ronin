// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { accountsView } from './claude-accounts.js';
export { useClaudeAgent, useCodexAgent, useGithubIssues, useJiraIssues, useLinearIssues } from './connections.js';
export { readModelsOnConnect, readModelsOnce } from './agent-models.js';
export { checkRunChoice, type RunAgentChoice, runChoicesOf } from './run-choices.js';
export { agentsOfRepos, type RepoAgent } from './repo-agents.js';
export { editRepo } from './repos.js';
export { type FirstSteps, firstSteps, workedSlugs } from './first-steps.js';
export { roninIsPerson } from './integrations.js';
export { workspaceRef, workspaceRefs } from './manage.js';
export { agentsInUse, programsRoutes } from './programs.js';
export { settingsRoutes } from './routes.js';
export { record } from './settings.js';
export { jiraProjects, linearTeams } from './tracker-people.js';
export { addRepo, createWorkspace, listWorkspaces } from './workspaces.js';
