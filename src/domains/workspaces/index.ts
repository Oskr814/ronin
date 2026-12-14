// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { accountsView } from './claude-accounts.js';
export { useClaudeAgent, useCodexAgent, useGithubIssues, useJiraIssues, useLinearIssues } from './connections.js';
export { readModelsOnConnect } from './agent-models.js';
export { editRepo } from './repos.js';
export { GITHUB_WEB } from './github-app.js';
export { workspaceRef, workspaceRefs } from './manage.js';
export { settingsRoutes } from './routes.js';
export { linearTeams, record } from './settings.js';
export { listWorkspaces } from './workspaces.js';
