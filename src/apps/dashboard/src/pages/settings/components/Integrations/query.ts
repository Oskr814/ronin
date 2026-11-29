// The query of one workspace's (#501, workspaces): null, the only one there is.
export const keyOf = (workspace: string | null) => ['settings', 'integrations', workspace ?? ''];
export const queryOf = (workspace: string | null) => ({ query: workspace ? { workspace } : {} });
