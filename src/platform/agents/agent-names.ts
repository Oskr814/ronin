// The agents ronin knows (#921), by the `kind` of their integration: what
// people read of each, and the resource each account's quota is kept under
// (platform/quotas/quotas.ts).

const NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex' };

export const agentName = (kind: string): string => NAMES[kind] ?? kind;

export const agentQuotaKey = (kind: string, account: string): string => `${kind}:${account}`;

// «la cuenta de Claude main», «la cuenta de Codex equipo».
export const agentAccountText = (kind: string, account: string): string => `la cuenta de ${agentName(kind)} ${account}`;
