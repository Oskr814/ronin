import { z } from 'zod';
import { getDb, type Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { AttachmentRefused, refused, type Attachment } from '@platform/agents/conversation/attachments.js';
import { workspaceBySlug } from '@platform/integrations/registry/credentials.js';
import { can } from '@domains/access/team.js';
import { PERM_REFUSAL, visibleRepos } from '@domains/access/visible.js';
import { dropAttachments, keepAttachments } from '@domains/chat/attachments.js';
import { wake } from '@domains/chat/lifecycle.js';
import { currentPart, isClosed } from '@domains/chat/parts.js';
import {
  addMessage,
  chooseSession,
  closeConversation,
  dropConversation,
  hasQueued,
  lastChoice,
  nameConversation,
  openConversation,
  sentInWorkspace,
  startConversation,
  withdrawMessage,
} from '@domains/chat/store.js';
import { skillPlace, skillsFor, type SkillPlace } from '@domains/chat/skills.js';
import type { ChatRef, Conversation } from '@domains/chat/types.js';
import type { Form } from '../form.js';
import { talkedAbout } from '@domains/review/findings/answers.js';
import { findingRef, withFindings } from './finding-refs.js';
import { offeredFor } from './offered.js';
import type { ChatOptions, ChatSent } from './types.js';
import { PART_CHANGE, type ThreadPlace } from './thread.js';
import { changeOf } from './view.js';
import { itemViewed, seen, viewed, type Viewer } from './viewed.js';

// A person's message to the chat (#1079): checked, written in its
// conversation, which is made the first time, and its session woken.

export const MISSING = 'no existe esa conversación';

const MAX_TEXT = 20_000;
// How long a message can be taken back to edit it: ronin starts to read it after that.
const HOLD_MS = 3_000;

const lineRef = z
  .object({
    kind: z.literal('code'),
    path: z
      .string()
      .min(1)
      .max(500)
      .regex(/^[^\r\n]+$/),
    from: z.number().int().positive(),
    to: z.number().int().positive(),
    sha: z.string().regex(/^[0-9a-f]{7,64}$/i),
  })
  .refine((r) => r.to >= r.from);

const MAX_SAID = 8_000;

const line = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]+$/);

// What the person saw of a comment (#1080): data for the agent, never what it acts on.
const commentRef = z
  .object({
    kind: z.literal('comment'),
    source: z.enum(['thread', 'comment', 'review']),
    id: z.string().regex(/^(review-comment:|review:)?[A-Za-z0-9_/#.-]{1,120}$/),
    thread: z
      .string()
      .regex(/^thread:[A-Za-z0-9_=-]{1,120}$/)
      .optional(),
    author: z.string().max(100),
    path: line(500).optional(),
    line: z.number().int().positive().optional(),
    url: z.url().max(500).optional(),
    said: z
      .array(z.strictObject({ author: z.string().max(100), body: z.string().max(MAX_SAID) }))
      .min(1)
      .max(50),
  })
  .strict()
  .refine((r) => r.said.reduce((n, c) => n + c.body.length, 0) <= MAX_SAID * 2);

// Where in the preview it was written (#1084): the app's page, and what it pointed at.
const previewRef = z.strictObject({
  kind: z.literal('preview'),
  page: z
    .string()
    .max(500)
    .regex(/^\/(?!\/)\S*$/),
  element: z
    .strictObject({
      label: line(300),
      selector: line(500).optional(),
      component: line(300).optional(),
      file: line(500).optional(),
    })
    .optional(),
});

const fieldsOf = z.object({
  clientId: z
    .string('Falta el identificador del mensaje.')
    .trim()
    .min(1, 'Falta el identificador del mensaje.')
    .max(100, 'El identificador del mensaje es demasiado largo.'),
  text: z.string().trim().max(MAX_TEXT, 'El mensaje es demasiado largo.').default(''),
  mode: z.enum(['ask', 'change'], 'Ese modo no existe.').default('ask'),
  skill: z
    .string()
    .regex(/^[a-z0-9-]{1,60}$/, 'Esa skill no existe.')
    .optional(),
  item: z.string().optional(),
  conversation: z.string().optional(),
  // Written in the box: it waits a moment, to be edited (#1356).
  hold: z.literal('1').optional(),
});

interface Sent extends z.infer<typeof fieldsOf> {
  refs: ChatRef[];
  // The path and query, never a host.
  pageUrl: string | null;
}

function sentOf(fields: Record<string, string>, files: number): Sent {
  const read = fieldsOf.safeParse(fields);
  if (!read.success) throw new DomainError(read.error.issues[0]!.message);
  const sent = { ...read.data, refs: refsOf(fields.refs), pageUrl: pageOf(fields.pageUrl) };
  if (!sent.text && !files && !sent.skill) throw new DomainError('Falta el mensaje.');

  return sent;
}

function refsOf(raw: string | undefined): ChatRef[] {
  let list: unknown;
  try {
    list = JSON.parse(raw || '[]');
  } catch {
    list = null;
  }
  const refs = z
    .array(z.union([lineRef, commentRef, previewRef, findingRef]))
    .max(20)
    .safeParse(list);
  if (!refs.success || refs.data.filter((r) => r.kind === 'preview').length > 1) throw new DomainError('No se entienden las referencias del mensaje.');

  return refs.data as ChatRef[];
}

const pageOf = (raw: string | undefined): string | null => (raw && /^\/(?!\/)\S*$/.test(raw) ? raw.slice(0, 500) : null);

interface Target {
  repo: string;
  branch: string | null;
  // Which skills it offers.
  place: SkillPlace;
  // Whether ronin may change its branch from here (Cambiar), and why not.
  change: ChatOptions['change'];
  // The items the page's actions are read on, besides the conversation's.
  items?: string[];
  // The page's, when a change asked there goes to the part in progress (#1209).
  toCurrent?: string;
  // Made, if it isn't there yet; `made`: only for this message.
  open(): Promise<{ conversation: Conversation; made: boolean }>;
}

const missing = () => new DomainError(MISSING, { status: 404 });

// Where the message goes: an item's conversation, one by its id, or a new one of the workspace.
async function targetOf(who: Viewer, db: Db, slug: string | null, sent: Sent): Promise<Target> {
  if (sent.item) {
    const what = await itemViewed(who, db, sent.item);
    if (!what?.entry) throw missing();
    const repo = what.entry.productRepo;

    return {
      repo,
      branch: what.branch,
      place: skillPlace('item', what.branch),
      change: changeOf(what, true),
      items: [what.place.item, ...what.place.related],
      ...(what.thread && isClosed(what.thread.here) && currentPart(what.thread.spec)?.open ? { toCurrent: what.place.item } : {}),
      open: async () => {
        const conversation = await openConversation(db, repo, what.place);
        // A part that closed (#1209): what came before folds, this goes with the rest.
        if (what.thread && isClosed(what.thread.here)) await closeConversation(db, conversation);
        if (what.thread && !what.conversation) await startAsOthers(db, conversation, what.thread, who.login);

        return { conversation, made: false };
      },
    };
  }

  if (sent.conversation) {
    const got = await seen(who, sent.conversation);
    if (!got) throw missing();
    const { conversation } = got;
    if (conversation.repo === null) throw new DomainError('Esta conversación no tiene un repositorio que leer.', { status: 409 });

    const shown = await viewed(who.access, conversation);
    const { branch } = shown;

    return {
      repo: conversation.repo,
      branch,
      place: skillPlace(conversation.kind, branch),
      change: changeOf(shown, true),
      open: async () => ({ conversation, made: false }),
    };
  }

  const workspace = slug ? await workspaceBySlug(db, slug) : null;
  const repos = (await visibleRepos(who.access)).map((e) => e.productRepo);
  // The one of the page it starts in; from a page of none, the first.
  const repo = repos.find((r) => sent.pageUrl?.includes(`/${r}/`)) ?? repos[0];
  if (!workspace || !repo) throw new DomainError('No hay un repositorio sobre el que conversar.', { status: 409 });

  return {
    repo,
    branch: null,
    place: 'workspace',
    change: { allowed: false, reason: null },
    open: async () => ({
      conversation: await startConversation(db, { workspaceId: workspace.id, owner: who.login, repo, text: sent.text || `/${sent.skill ?? ''}` }),
      made: true,
    }),
  };
}

// The first message in a part's conversation: the model and the mode they chose in the spec's chat.
async function startAsOthers(db: Db, conversation: Conversation, thread: ThreadPlace, login: string): Promise<void> {
  const chosen = await lastChoice(
    db,
    thread.conversations.map((c) => c.id),
    login,
  );
  if (chosen) await chooseSession(db, conversation, login, chosen);
}

// Cambiar where ronin may change the branch; the skill asked for, if the conversation offers it, and in the mode it needs.
function checkSkill(sent: Sent, target: Target): void {
  if (sent.mode === 'change' && !target.change.allowed)
    throw new DomainError(target.change.reason ?? 'Aquí ronin solo responde: elige Preguntar.', { status: 409 });
  if (!sent.skill) return;

  const skill = skillsFor(target.place).find((s) => s.name === sent.skill);
  if (!skill) throw new DomainError('Esa skill no está disponible en esta conversación.');
  if (skill.changes && sent.mode !== 'change') throw new DomainError(`/${skill.name} cambia la rama: elige Cambiar para usarla.`, { status: 409 });
}

export async function send(who: Viewer, slug: string | null, { fields, files }: Form): Promise<ChatSent> {
  const db = getDb();
  const sent = sentOf(fields, files.length);
  const target = await targetOf(who, db, slug, sent);
  if (!can(who.access, target.repo, 'acciones')) throw new DomainError(PERM_REFUSAL.acciones, { status: 403 });
  checkSkill(sent, target);
  const why = refused(files);
  if (why) throw refusedFiles(why);

  // Sent again because its answer never came: the same conversation, not another.
  if (!sent.item && !sent.conversation && slug) {
    const workspace = await workspaceBySlug(db, slug);
    const before = workspace ? await sentInWorkspace(db, workspace.id, who.login, sent.clientId) : null;
    if (before) return before;
  }

  // A finding added to it (#1149), as it's kept: before anything is made.
  const refs = await withFindings(db, target.repo, sent.refs);
  const { conversation, made } = await target.open();
  let kept: Attachment[] = [];
  let written: { n: number; repeated: boolean };
  try {
    const offered = await offeredFor(who, conversation, [...new Set([...conversation.items, ...(target.items ?? [])])]);
    if (target.toCurrent) offered?.push({ action: PART_CHANGE, item: target.toCurrent });
    kept = await keepAttachments(conversation.id, files);
    written = await addMessage(db, conversation, {
      kind: 'person',
      author: who.login,
      clientId: sent.clientId,
      text: sent.text,
      status: 'queued',
      mode: sent.mode,
      ...(sent.skill ? { skill: sent.skill } : {}),
      attachments: kept,
      refs,
      ...(sent.pageUrl ? { pageUrl: sent.pageUrl } : {}),
      ...(offered ? { offered } : {}),
      ...(sent.hold ? { holdMs: HOLD_MS } : {}),
    });
  } catch (error) {
    await dropAttachments(kept);
    if (made) await dropConversation(db, conversation.id);
    throw error instanceof AttachmentRefused ? refusedFiles(error) : error;
  }
  if (written.repeated) await dropAttachments(kept);
  // Added to the chat (#1149, part 5): a «covered» mark stays shown, whichever answer is looked at.
  else
    await talkedAbout(
      db,
      target.repo,
      refs.flatMap((r) => (r.kind === 'finding' ? [r.id] : [])),
    );
  // One opened before its first message (by choosing its model) is named by it.
  if (!written.repeated && conversation.kind === 'workspace' && conversation.title === null)
    await nameConversation(db, conversation.id, sent.text || `/${sent.skill ?? ''}`);
  if (await hasQueued(db, conversation.id, who.login)) await wake(db, conversation, who.login, target.branch);
  if (!written.repeated) log.info(`tablero: ${who.login} le escribió a ronin en el chat (${conversation.id})`);

  return { conversation: conversation.id, n: written.n, ...(sent.hold && !written.repeated ? { editMs: HOLD_MS } : {}) };
}

// Editar (#1356): their last message goes back to their box, before ronin reads it.
export async function withdraw(who: Viewer, id: string, n: number): Promise<void> {
  const got = await seen(who, id);
  if (!got) throw new DomainError(MISSING, { status: 404 });
  if (!(await withdrawMessage(got.db, got.conversation, who.login, n)))
    throw new DomainError('El mensaje ya se está leyendo: no se puede editar.', { status: 409 });
}

const refusedFiles = (error: AttachmentRefused) => new DomainError(error.message, { status: error.why === 'type' ? 415 : 413 });
