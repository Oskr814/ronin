import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { TurnResult } from '@platform/integrations/contract/agent.js';
import type { Access } from '@domains/access/types.js';
import { chatActionNews, startChatActions, WAITING, type ChatActions } from '@domains/chat/actions/session.js';
import { getChatAction, type ChatAction } from '@domains/chat/actions/store.js';
import { SpecConversation, type SpecAgent } from '@domains/spec/conversation.js';
import { createSession, listMessages, type SpecSession } from '@domains/spec/store.js';
import { fakeOps, newSession } from '@domains/spec/__tests__/conversation-helpers.js';
import type { ActionView } from '@apps/api/dashboard/items/types.js';

// Aprobar el spec and Detener asked for in the spec's conversation while it
// goes on (#1086), end to end with a fake agent and a real database: the
// person writes in the spec, the agent asks with `ronin-act`, hears
// `waiting`, the API leaves the card in the issue's conversation, the
// person confirms it as the button does, and the next answer knows it.

const REPO = 'northwind/shoppingcart';
const ISSUE = `${REPO}#12`;
const PR = `${REPO}#27`;
const HEAD = 'b'.repeat(40);
const ANA = 'persona';
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }],
}));

// The pages of issue #12 and its spec's PR #27: what each offers, and who has the permission.
const page = vi.hoisted(() => ({ offers: new Set<string>(), acting: new Set<string>() }));
const accessOf = vi.hoisted(() => (login: string): Access => ({
  admin: false,
  repos: [{ repo: 'northwind/shoppingcart', role: 'todo', perms: { notas: true, aprobar: true, acciones: page.acting.has(login), desplegar: false } }],
}));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async ({ login }: { login: string }) => accessOf(login),
}));
vi.mock('@apps/api/dashboard/items/service.js', () => {
  const entry = { productRepo: 'northwind/shoppingcart' };
  const LABELS: Record<string, string> = { 'approve-spec': 'Aprobar el spec', 'spec-stop': 'Detener el spec' };
  const refOf = (id: string) =>
    id === 'northwind/shoppingcart#12'
      ? { kind: 'issue', number: 12, pr: 27 }
      : id === 'northwind/shoppingcart#27'
        ? { kind: 'pr', number: 27, issue: 12 }
        : null;
  // Aprobar el spec is the PR's; Detener, the issue's.
  const listed = (ref: { kind: string }, login: string): ActionView[] =>
    [...page.offers]
      .filter((id) => page.acting.has(login) && (id === 'approve-spec') === (ref.kind === 'pr'))
      .map((id) => ({ id, label: LABELS[id], help: `Ayuda de ${id}.`, place: 'head', confirm: true, command: id }) as unknown as ActionView);
  const context = (id: string) => {
    const ref = refOf(id);

    return ref ? { entry, ref, gh: undefined, detail: { pr: { number: 27 } } } : null;
  };

  return {
    itemRef: async (_: Access, id: string) => (refOf(id) ? { entry, ref: refOf(id), gh: undefined } : null),
    itemContext: async (_: Access, id: string) => context(id),
    actionsOf: async (ctx: { ref: { kind: string } }, who: { login: string }) => listed(ctx.ref, who.login),
    offeredTo: async (ctx: { ref: { kind: string } }, who: { login: string }) => ({
      actions: listed(ctx.ref, who.login),
      why: () => 'La página no lo ofrece ahora.',
    }),
    filesContext: async (_: Access, id: string) => (refOf(id) ? { entry, prNumber: 27, files: { headSha: HEAD, threads: [] } } : null),
  };
});
const acts = vi.hoisted(() => ({
  decideFor: vi.fn(async () => ({ url: 'https://example.test/pr/27' })),
  filesActionFor: vi.fn(async () => ({ ok: true })),
  itemActionFor: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@apps/api/dashboard/items/service/acts.js', () => acts);
const stops = vi.hoisted(() => ({ stopSpecOf: vi.fn(async () => {}) }));
vi.mock('@apps/api/dashboard/spec/stop.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@apps/api/dashboard/spec/stop.js')>()),
  ...stops,
}));
// The spec's process isn't started: the test drives its conversation.
vi.mock('@domains/spec/lifecycle.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/spec/lifecycle.js')>()),
  wake: vi.fn(async () => {}),
}));

const { takeChatAction } = await import('../actions/take.js');
const { chatRoutes } = await import('../routes.js');
const { specRoutes } = await import('@apps/api/dashboard/spec.js');

// An agent whose answers run what the test says: asking with ronin-act.
class ActingAgent implements SpecAgent {
  busy = false;
  sessionId: string | null = 'agent-session-1';
  asked: string[] = [];
  constructor(private readonly answers: Array<() => Promise<void>>) {}

  async ask(text: string): Promise<TurnResult> {
    this.asked.push(text);
    await this.answers.shift()?.();

    return { ok: true, reply: 'Listo.\n<!-- ronin:turn {"suggestions": [], "changed": []} -->', costUsd: 0, durationMs: 1, interrupted: false };
  }
}

describe.skipIf(!TEST_DATABASE_URL)('Aprobar el spec and Detener from the spec’s conversation (#1086)', () => {
  let drop: () => Promise<void>;
  let acting: ChatActions | null = null;
  let session: SpecSession;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    page.offers = new Set(['approve-spec', 'spec-stop']);
    page.acting = new Set([ANA, 'otra']);
    session = await createSession(db!, newSession({ item: ISSUE, issue: String(Date.now()), issueNumber: 12, issueKey: ISSUE }));
    acting = await startChatActions({ repo: REPO, label: 'spec', db: db!, wait: { takeMs: 3_000, pollMs: 20 }, fromRun: () => true });
    acting.server.bind(process.pid);
  });

  afterEach(async () => {
    await acting?.server.close();
    acting = null;
  });

  // What ronin-act sends.
  async function act(name: string, input: object = {}): Promise<Record<string, unknown>> {
    const res = await fetch(`${acting!.server.url}/actions/${name}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${acting!.server.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });

    return (await res.json()) as Record<string, unknown>;
  }

  // The API's listener: what's asking, taken.
  async function takes(): Promise<void> {
    for (let i = 0; i < 200; i++) {
      const row = await db!.selectFrom('chat_actions').select('id').where('spec_session_id', '=', session.id).where('status', '=', 'asking').executeTakeFirst();
      if (row) {
        await takeChatAction(row.id);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  // ronin asks in its answer, as the API takes it; what it heard.
  const asking = (name: string, heard: Array<Record<string, unknown>>) => async () => {
    const [answer] = await Promise.all([act(name), takes()]);
    heard.push(answer);
  };

  // What the person writes in the spec, as the page sends it.
  async function write(text: string, login = ANA) {
    const res = await specRoutes().request(
      `/${session.id}/messages`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) },
      {
        session: { login, token: 't' },
        access: accessOf(login),
      } as never,
    );

    return res.status;
  }

  async function click(id: string, what: 'confirm' | 'cancel', login = ANA) {
    const res = await chatRoutes().request(`/actions/${id}/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, {
      session: { login, token: 't' },
      access: accessOf(login),
    } as never);

    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  const conversationOf = (agent: SpecAgent) =>
    new SpecConversation({
      db: db!,
      session,
      agent,
      ops: fakeOps(new Set()),
      intro: async () => 'INTRO',
      quotaWait: async () => null,
      actions: { asking: acting!.asking, news: (conversation, since) => chatActionNews(db!, conversation, since, { spec: session.id }) },
    });

  const cardsOf = async (): Promise<ChatAction[]> => {
    const rows = await db!.selectFrom('chat_actions').select('id').where('spec_session_id', '=', session.id).orderBy('created_at').execute();

    return Promise.all(rows.map(async (r) => (await getChatAction(db!, r.id))!));
  };

  it('leaves Aprobar el spec as a card in the issue’s conversation, and confirming it approves as the button does', async () => {
    // Arrange
    const heard: Array<Record<string, unknown>> = [];
    const agent = new ActingAgent([asking('spec.approve', heard), async () => {}]);
    const conversation = conversationOf(agent);
    await write('Está bien así: apruébalo');

    // Act
    await conversation.turn();
    const [card] = await cardsOf();
    const pending = card!.status;
    const confirmed = await click(card!.id, 'confirm');
    await write('¿Ya quedó?');
    await conversation.turn();

    // Assert
    const answer = (await listMessages(db!, session.id)).find((m) => m.author === 'ronin')!;
    expect(heard).toEqual([{ ok: true, status: 'waiting', done: false, message: WAITING }]);
    expect(pending).toBe('pending');
    expect(card).toMatchObject({ item: PR, action: 'approve-spec', askedBy: ANA, headSha: HEAD, messageN: null, spec: { session: session.id, n: answer.n } });
    expect(card!.card?.title).toBe('Aprobar el spec del pull request #27');
    expect(confirmed).toMatchObject({ status: 200, body: { status: 'done', spec: { session: session.id, after: answer.n } } });
    expect(acts.decideFor).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ session: { login: ANA, token: 't' } }),
      PR,
      { decision: 'approve', headSha: HEAD },
      undefined,
    );
    expect(agent.asked[0]).toContain('`spec.approve`');
    expect(agent.asked[1]).toContain('La tarjeta «Aprobar el spec del pull request #27» se confirmó y se hizo.');
  });

  it('leaves Detener as a card, and confirming it stops the spec as the button does', async () => {
    // Arrange
    const heard: Array<Record<string, unknown>> = [];
    const conversation = conversationOf(new ActingAgent([asking('spec.stop', heard)]));
    await write('Mejor detenlo, lo vemos el mes que viene');

    // Act
    await conversation.turn();
    const [card] = await cardsOf();
    const confirmed = await click(card!.id, 'confirm');

    // Assert
    expect(heard[0]).toMatchObject({ status: 'waiting' });
    expect(card).toMatchObject({ item: ISSUE, action: 'spec-stop', status: 'pending' });
    expect(card!.card?.title).toBe('Detener el spec del issue #12');
    expect(confirmed.body).toMatchObject({ status: 'done' });
    expect(stops.stopSpecOf).toHaveBeenCalledExactlyOnceWith(db, expect.objectContaining({ login: ANA }), ISSUE);
  });

  it('refuses it when who wrote has no permission any more, and leaves no card', async () => {
    // Arrange
    const heard: Array<Record<string, unknown>> = [];
    const conversation = conversationOf(new ActingAgent([asking('spec.approve', heard)]));
    await write('Apruébalo');
    page.acting.delete(ANA);

    // Act
    await conversation.turn();

    // Assert
    expect(heard).toEqual([{ error: expect.stringMatching(/^No tienes permiso/) }]);
    expect((await cardsOf()).map((c) => c.status)).toEqual(['refused']);
    expect(acts.decideFor).not.toHaveBeenCalled();
  });

  it('can’t ask for what the page doesn’t offer who wrote, and who has no permission can’t write', async () => {
    // Arrange
    page.offers = new Set(['spec-stop']);
    const heard: Array<Record<string, unknown>> = [];
    const conversation = conversationOf(new ActingAgent([asking('spec.approve', heard)]));
    await write('Apruébalo');
    page.acting.delete('otra');

    // Act
    await conversation.turn();
    const refused = await write('Y apruébalo tú', 'otra');

    // Assert
    expect(heard).toEqual([{ error: 'esta corrida no puede usar "spec.approve"' }]);
    expect(await cardsOf()).toEqual([]);
    expect(refused).toBe(403);
  });

  it('never confirms the card itself: only who asked does, from the page', async () => {
    // Arrange
    const heard: Array<Record<string, unknown>> = [];
    const conversation = conversationOf(
      new ActingAgent([
        async () => {
          await asking('spec.approve', heard)();
          heard.push(await act('chat.confirm'));
        },
      ]),
    );
    await write('Apruébalo');

    // Act
    await conversation.turn();
    const [card] = await cardsOf();
    const byOther = await click(card!.id, 'confirm', 'otra');

    // Assert
    expect(heard[0]).toMatchObject({ status: 'waiting' });
    expect(heard[1]).toEqual({ error: expect.any(String) });
    expect(byOther.status).toBe(403);
    expect((await getChatAction(db!, card!.id))?.status).toBe('pending');
    expect(acts.decideFor).not.toHaveBeenCalled();
  });
});
