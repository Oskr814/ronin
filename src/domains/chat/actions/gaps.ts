import type { Db } from '@platform/db/db.js';
import { workspaceOf } from '@platform/integrations/registry/credentials.js';

// What was asked for in a chat and ronin couldn't do (#1143), in
// `chat_gaps`: noted by the agent (gap.note), or by its session when
// `ronin-act` refused an action. Only to be read later with SQL
// (docs/GAPS.md): nothing shows it, and no event says it was kept.

export type GapWhy = 'no-action' | 'scope' | 'failed' | 'rejected';

export interface NewGap {
  repo: string;
  // One of the two: the chat's conversation, or the spec's session.
  conversation: string | null;
  spec: string | null;
  // The person's message that asked, in that conversation or in that spec.
  messageN: number | null;
  login: string;
  // In the person's words; null when ronin refused it on its own.
  asked: string | null;
  why: GapWhy;
  would: string | null;
  // Only of `rejected`: the action the agent tried.
  action: string | null;
  agent: string | null;
  model: string | null;
}

const MAX_ACTION = 200;

// Where it was asked: the conversation's issue, or its PR without one; the
// workspace's has no item, and says its workspace.
async function placeOf(db: Db, gap: NewGap): Promise<{ item: string | null; workspace: string | null }> {
  if (gap.spec !== null) {
    const spec = await db.selectFrom('spec_sessions').select('item').where('id', '=', gap.spec).executeTakeFirst();

    return { item: spec?.item ?? null, workspace: null };
  }
  if (gap.conversation === null) return { item: null, workspace: null };

  const [conversation, items] = await Promise.all([
    db.selectFrom('conversations').select('workspace_id').where('id', '=', gap.conversation).executeTakeFirst(),
    db
      .selectFrom('conversation_items')
      .select(['item', 'kind'])
      .where('conversation_id', '=', gap.conversation)
      .orderBy('created_at')
      .orderBy('item')
      .execute(),
  ]);

  return { item: (items.find((i) => i.kind === 'issue') ?? items[0])?.item ?? null, workspace: conversation?.workspace_id ?? null };
}

export async function noteGap(db: Db, gap: NewGap): Promise<void> {
  const { item, workspace } = await placeOf(db, gap);

  await db
    .insertInto('chat_gaps')
    .values({
      workspace_id: workspace ?? (await workspaceOf(db, gap.repo))?.id ?? null,
      conversation_id: gap.conversation,
      spec_session_id: gap.spec,
      item,
      message_n: gap.messageN,
      login: gap.login,
      asked: gap.asked,
      why: gap.why,
      would: gap.would,
      action: gap.action?.slice(0, MAX_ACTION) ?? null,
      agent: gap.agent,
      model: gap.model,
    })
    .execute();
}
