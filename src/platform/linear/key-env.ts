// Where a Linear connection's key goes in the environment (#713): the
// variable repos.json named (`config.apiKeyEnv`), or one of its own for a
// connection made in Ajustes. The keys are put there at start and every
// minute (registry/boot.ts, applyLinearKeys); a workspace's repos read the
// key of its connection from there (config/repos-store.ts, reposInDb).
export const linearKeyEnv = (id: string, connectionConfig: Record<string, unknown> | null | undefined): string =>
  typeof connectionConfig?.apiKeyEnv === 'string' && connectionConfig.apiKeyEnv ? connectionConfig.apiKeyEnv : `LINEAR_API_KEY_CONNECTION_${id}`;
