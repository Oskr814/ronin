import { z } from 'zod';
import { getDb, type Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { workspaceBySlug } from '@platform/integrations/registry/credentials.js';
import { can } from '@domains/access/team.js';
import { PERM_REFUSAL, visibleRepos } from '@domains/access/visible.js';
import { chooseSession, getConversation, getSession, openConversation, startConversation } from '@domains/chat/store.js';
import { tellConnection } from '@domains/chat/lifecycle.js';
import { entryWithConnection } from '@platform/agents/agent-entry.js';
import { chosenConnection, sessionEntry, withKeeps } from './agents.js';
import { handoverTokens, keepsSession, switchLine } from '@domains/chat/switch.js';
import type { Conversation } from '@domains/chat/types.js';
import { MISSING } from './send.js';
import type { ChatOptions, ChatSessionChosen } from './types.js';
import { modelsOf } from './models.js';
import { changeOf, sessionOf, type Viewed } from './view.js';
import { itemViewed, seen, viewed, type Viewer } from './viewed.js';

// What the person chooses for their own session of a conversation (#1078):
// the mode, the model and its effort. Written by who may write in it; the
// conversation is made if nobody wrote in it yet, as the first message
// makes it (send.ts).

export const sessionChoice = z.object({
  item: z.string().min(1).max(500).optional(),
  conversation: z.string().min(1).max(100).optional(),
  mode: z.enum(['ask', 'change'], 'Ese modo no existe.').optional(),
  model: z.string('Falta el modelo.').min(1, 'Falta el modelo.').max(200).optional(),
  effort: z.string('Falta el esfuerzo.').min(1, 'Falta el esfuerzo.').max(50).optional(),
  // The agent connection (#1302): another one starts with its models and its levels.
  agent: z.string('Falta la conexión.').min(1, 'Falta la conexión.').max(40).optional(),
});

export type SessionChoice = z.infer<typeof sessionChoice>;

const missing = () => new DomainError(MISSING, { status: 404 });

interface Place {
  viewed: Viewed;
  open(): Promise<Conversation>;
}

// The item's conversation, one by its id, or a new one of the workspace.
async function placeOf(who: Viewer, db: Db, slug: string | null, asked: SessionChoice): Promise<Place> {
  if (asked.item !== undefined) {
    const what = await itemViewed(who, db, asked.item);
    if (!what?.entry) throw missing();
    const repo = what.entry.productRepo;

    return { viewed: what, open: async () => what.conversation ?? openConversation(db, repo, what.place) };
  }

  if (asked.conversation !== undefined) {
    const got = await seen(who, asked.conversation);
    if (!got) throw missing();
    const { conversation } = got;

    return { viewed: await viewed(who.access, conversation), open: async () => conversation };
  }

  const workspace = slug ? await workspaceBySlug(db, slug) : null;
  const entry = (await visibleRepos(who.access))[0] ?? null;
  if (!workspace || !entry) throw new DomainError('No hay un repositorio sobre el que conversar.', { status: 409 });

  return {
    viewed: { conversation: null, kind: 'workspace', entry, branch: null, change: false },
    open: () => startConversation(db, { workspaceId: workspace.id, owner: who.login, repo: entry.productRepo, text: '' }),
  };
}

// The effort a model keeps when it changes: the one it had, if it takes it; if not, medium or its first.
function effortFor(model: ChatOptions['models'][number], had: string): string {
  if (!had || model.efforts.includes(had)) return had;

  return model.efforts.includes('medium') ? 'medium' : (model.efforts[0] ?? '');
}

export async function chooseFor(who: Viewer, slug: string | null, asked: SessionChoice): Promise<ChatSessionChosen> {
  const db = getDb();
  const place = await placeOf(who, db, slug, asked);
  const { entry } = place.viewed;
  if (!entry || !can(who.access, entry.productRepo, 'acciones')) throw new DomainError(PERM_REFUSAL.acciones, { status: 403 });

  if (asked.mode === 'change') {
    const change = changeOf(place.viewed, true);
    if (!change.allowed) throw new DomainError(change.reason ?? 'Aquí ronin solo responde.', { status: 409 });
  }

  // Its connection (#1302): the one asked, or the one it had.
  const switched = asked.agent !== undefined ? await chosenConnection(db, entry, asked.agent) : null;
  const had = await sessionEntry(db, entry, place.viewed.conversation, who.login);
  const runs = switched ? await entryWithConnection(db, entry, switched.agent.id) : had;
  const changes = switched !== null && switched.agent.id !== had?.agentConnectionId;
  const now = await sessionOf(db, { ...place.viewed, entry: runs }, who.login, true);
  // Another connection runs at its own levels, unless a model of it comes with it.
  if (changes && asked.model === undefined) {
    now.model = '';
    now.effort = '';
  }
  // The one it runs with too, though it's not used any more (#1353): its effort can still change.
  const models = await modelsOf(runs, now.model);
  const model = asked.model ?? now.model;
  const chosen = models.find((m) => m.id === model);
  if (asked.model !== undefined && !chosen) throw new DomainError('Ese modelo no está disponible.');
  if (asked.effort !== undefined && !chosen?.efforts.includes(asked.effort)) throw new DomainError('Ese esfuerzo no está disponible para el modelo.');

  const effort = asked.effort ?? (asked.model !== undefined && chosen ? effortFor(chosen, now.effort) : undefined);
  const conversation = await place.open();
  const choice = {
    ...(asked.mode !== undefined ? { mode: asked.mode } : {}),
    ...(asked.model !== undefined ? { model: asked.model } : changes ? { model: null } : {}),
    ...(effort !== undefined && effort !== now.effort ? { effort } : changes ? { effort: null } : {}),
    ...(switched ? { connectionId: switched.id } : {}),
  };
  const before = changes ? await getSession(db, conversation.id, who.login) : null;
  await chooseSession(db, conversation, who.login, choice);
  if (changes) {
    await tellConnection(db, conversation, who.login, switched.id);
    // Where it happened, only to them: whether it goes on with the session, or gets what was said.
    if (before?.agentSession) {
      const provider = models.find((m) => m.id === (asked.model ?? ''))?.provider;
      const listed = provider === undefined ? await withKeeps(db, entry, [switched.agent], conversation, who.login) : null;
      const keeps = listed ? listed[0]!.keeps : keepsSession(before.agent, { kind: switched.agent.agent, provider });
      await switchLine(db, conversation, who.login, switched.agent.name, keeps, keeps ? 0 : await handoverTokens(db, conversation.id, who.login));
    }
  }
  // A spec's chat is one (#1209): the same in all of its parts.
  for (const other of place.viewed.thread?.conversations ?? []) {
    const found = other.id === conversation.id ? null : await getConversation(db, other.id);
    if (found) await chooseSession(db, found, who.login, choice);
  }

  return { conversation: conversation.id, session: await sessionOf(db, { ...place.viewed, conversation, entry: runs }, who.login, true) };
}
