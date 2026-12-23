import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { entryWithConnection } from '@platform/agents/agent-entry.js';
import { agentQuotaKey } from '@platform/agents/agent-names.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { agentAccountOf } from '@platform/config/repos-store.js';
import { quotaFor } from '@platform/quotas/quotas.js';
import { getSession } from '@domains/chat/store.js';
import type { Conversation } from '@domains/chat/types.js';
import { keepsSession } from '@domains/chat/switch.js';
import { agentModelsOf } from '@platform/agents/agent-models.js';
import { repoAccount } from '@platform/agents/repo-agent.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { agentModelFor } from '@platform/config/config.js';
import type { ChatOptions } from './types.js';

// The agent connections a conversation can run with (#1302): the ones of
// its repo's workspace, Claude's (a subscription or a gateway) and Codex's.
// Chosen per conversation, by each person for their own session; none
// chosen, the workspace's default.

type ChatAgent = ChatOptions['agents'][number];

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });

// Why a connection can't take the conversation now, or null.
async function whyNot(integration: string, account: string): Promise<string | null> {
  const quota = await quotaFor(agentQuotaKey(integration, account)).catch(() => null);
  if (quota?.state !== 'exhausted') return null;
  if (quota.reason === 'login') return 'Sin sesión';

  return quota.resetAt ? `Sin cuota hasta las ${timeOf(quota.resetAt)} UTC` : 'Sin cuota';
}

export async function agentsOf(db: Db, entry: RepoEntry | null): Promise<ChatAgent[]> {
  if (!entry) return [];

  const rows = await db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .innerJoin('workspace_agents', 'workspace_agents.workspace_id', 'workspaces.id')
    .innerJoin('connections', 'connections.id', 'workspace_agents.connection_id')
    .select([
      'connections.id',
      'connections.name',
      'connections.integration',
      'connections.config',
      'connections.credential_kind as kind',
      sql<boolean>`connections.id = workspaces.default_agent_connection_id`.as('default'),
    ])
    .where('projects.repo', '=', entry.productRepo)
    .where('connections.disabled_at', 'is', null)
    .where('connections.integration', 'in', ['claude', 'codex'])
    .orderBy('connections.name')
    .execute();

  return Promise.all(
    rows.map(async (r) => {
      const why = await whyNot(r.integration, agentAccountOf(r.integration, r.config));

      return {
        id: String(r.id),
        name: r.name,
        agent: r.integration,
        how: r.kind === 'gateway' ? 'gateway' : r.integration === 'codex' ? 'account' : 'subscription',
        default: Boolean(r.default),
        why,
        keeps: true,
      } satisfies ChatAgent;
    }),
  );
}

// The entry a person's session runs with: the connection they chose, or
// the workspace's default (the entry as it is).
export async function sessionEntry(db: Db, entry: RepoEntry | null, conversation: Conversation | null, login: string): Promise<RepoEntry | null> {
  if (!entry || !conversation) return entry;

  const chosen = (await getSession(db, conversation.id, login))?.connectionId ?? null;

  return chosen ? entryWithConnection(db, entry, chosen) : entry;
}

// One of the workspace's, or a refusal. Its default is stored as none: the
// conversation follows the workspace's default if that changes.
export async function chosenConnection(db: Db, entry: RepoEntry, id: string): Promise<{ id: string | null; agent: ChatAgent }> {
  const agent = (await agentsOf(db, entry)).find((a) => a.id === id);
  if (!agent) throw new DomainError('Esa conexión no está en el workspace.');

  return { id: agent.default ? null : agent.id, agent };
}

// Whether moving the session to each one goes on with it (keepsSession):
// at the model the chat runs with there. Without a session of its agent
// yet, nothing is lost.
export async function withKeeps(db: Db, entry: RepoEntry | null, agents: ChatAgent[], conversation: Conversation | null, login: string): Promise<ChatAgent[]> {
  const session = conversation ? await getSession(db, conversation.id, login) : null;
  if (!entry || !session?.agentSession) return agents;

  return Promise.all(
    agents.map(async (a) => {
      const there = await entryWithConnection(db, entry, a.id);
      const model = await withActiveRepo(there, async () => agentModelFor('chat'));
      const listed = (await agentModelsOf(a.agent, repoAccount(there).account))?.models ?? [];
      const provider = listed.find((m) => m.value === model)?.provider ?? null;

      return { ...a, keeps: keepsSession(session.agent, { kind: a.agent, provider }) };
    }),
  );
}
