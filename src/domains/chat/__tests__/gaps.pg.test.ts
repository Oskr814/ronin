import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startActionsServer, type ActionsServer } from '@platform/actions/server.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { addMessage, openConversation, startConversation } from '../store.js';
import { listCards } from '../actions/store.js';
import { startChatActions, type ChatActions, type ChatActionsOptions, type ChatAsked } from '../actions/session.js';

// What was asked for in a chat and ronin couldn't do (#1143), kept from what
// the agent runs: bin/ronin-act itself, against the session's server.

const execFileAsync = promisify(execFile);
const CLI = resolve('bin/ronin-act');
const REPO = 'northwind/shoppingcart';
const BY = { agent: 'claude', model: 'opus' };
const NOTE = ['gap.note', '--asked', 'Manda el resumen\n por correo', '--why', 'no-action', '--would', 'Una acción que mande correos'];

describe.skipIf(!TEST_DATABASE_URL)('what ronin could not do in a chat', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let workspace = '';
  let server: ActionsServer | null = null;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    workspace = (
      await db.insertInto('workspaces').values({ slug: 'northwind', name: 'Northwind', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).execute();
  });

  beforeEach(async () => {
    await db.deleteFrom('chat_gaps').execute();
  });

  afterEach(async () => {
    await server?.close();
    server = null;
  });

  afterAll(async () => {
    await drop();
  });

  async function started(opts: Partial<ChatActionsOptions>, asked: ChatAsked | null): Promise<ChatActions> {
    const acting = await startChatActions({ repo: REPO, label: 'chat', db, by: BY, fromRun: () => true, ...opts });
    server = acting.server;
    acting.server.bind(process.pid);
    acting.asking(asked);

    return acting;
  }

  // The agent's side: the command, as it runs it.
  async function act(args: string[]): Promise<{ ok: boolean; out: string }> {
    const env = { PATH: process.env.PATH, RONIN_ACTIONS_URL: server!.url, RONIN_ACTIONS_TOKEN: server!.token };

    return execFileAsync(CLI, args, { env }).then(
      ({ stdout }) => ({ ok: true, out: stdout }),
      (error: { stderr: string }) => ({ ok: false, out: error.stderr }),
    );
  }

  const gaps = () => db.selectFrom('chat_gaps').selectAll().orderBy('created_at').execute();

  // An issue's conversation, with its PR, and someone's message in it.
  async function itemChat(n: number) {
    await openConversation(db, REPO, { item: `${REPO}#${n}`, kind: 'change', related: [] });
    const conversation = await openConversation(db, REPO, { item: `${REPO}#${n + 1}`, kind: 'issue', related: [`${REPO}#${n}`] });
    const message = await addMessage(db, conversation, { kind: 'person', author: 'persona', text: 'Manda el resumen por correo', status: 'taken' });

    return { conversation, messageN: message.n };
  }

  it('keeps what the agent noted, with who asked, where and the model, and leaves no card', async () => {
    // Arrange
    const { conversation, messageN } = await itemChat(10);
    const steps: string[] = [];
    await started({ conversation: conversation.id, onDone: (step) => steps.push(step) }, { messageN, by: 'persona', offered: [] });

    // Act
    const noted = await act(NOTE);

    // Assert
    expect(noted.ok).toBe(true);
    expect(await gaps()).toEqual([
      {
        id: expect.any(String),
        created_at: expect.any(Date),
        workspace_id: workspace,
        conversation_id: conversation.id,
        spec_session_id: null,
        item: `${REPO}#11`,
        message_n: messageN,
        login: 'persona',
        asked: 'Manda el resumen por correo',
        why: 'no-action',
        would: 'Una acción que mande correos',
        action: null,
        agent: 'claude',
        model: 'opus',
      },
    ]);
    expect(await db.selectFrom('chat_actions').select('id').execute()).toEqual([]);
    expect(await listCards(db, conversation.id)).toEqual([]);
    expect(steps).toEqual([]);
  });

  it("keeps the workspace chat's with its workspace and no item", async () => {
    // Arrange
    const conversation = await startConversation(db, { workspaceId: workspace, owner: 'persona', repo: REPO, text: 'Manda el resumen' });
    await started({ conversation: conversation.id }, { messageN: null, by: 'persona', offered: [] });

    // Act
    await act(NOTE);

    // Assert
    expect(await gaps()).toMatchObject([{ workspace_id: workspace, conversation_id: conversation.id, item: null, login: 'persona' }]);
  });

  it('keeps an action ronin-act refused, by its name and once per turn', async () => {
    // Arrange
    const { conversation, messageN } = await itemChat(40);
    const acting = await started({ conversation: conversation.id }, { messageN, by: 'persona', offered: [] });

    // Act
    const unknown = await act(['email.send', '--to', 'alguien']);
    await act(['email.send']);
    await act(['pr.merge']);
    await act(['pr.close', '--help']);
    acting.asking({ messageN, by: 'persona', offered: [] });
    await act(['email.send']);

    // Assert
    expect(unknown.ok).toBe(false);
    expect(unknown.out.trim().split('\n').at(-1)).toBe('ronin-act: esta corrida no tiene "email.send"');
    expect((await gaps()).map((g) => [g.why, g.action, g.asked, g.message_n, g.login])).toEqual([
      ['rejected', 'email.send', null, messageN, 'persona'],
      ['rejected', 'pr.merge', null, messageN, 'persona'],
      ['rejected', 'email.send', null, messageN, 'persona'],
    ]);
  });

  it("keeps nothing of an action given wrong, nor between a chat's turns", async () => {
    // Arrange
    const { conversation, messageN } = await itemChat(50);
    const acting = await started({ conversation: conversation.id }, { messageN, by: 'persona', offered: [] });

    // Act
    const wrong = await act(['gap.note', '--asked', 'Algo', '--why', 'rejected']);
    acting.asking(null);
    const between = await act(['email.send']);

    // Assert
    expect([wrong.ok, between.ok]).toEqual([false, false]);
    expect(await gaps()).toEqual([]);
  });

  it('keeps nothing of what is refused out of a chat, where gap.note is not allowed', async () => {
    // Arrange
    server = await startActionsServer({
      scope: { threads: [], triggers: [], allowed: ['pr.comment', 'gap.note'] },
      label: 'corrida',
      checkout: () => Promise.reject(new Error('sin checkout')),
      execute: async () => ({}),
      fromRun: () => true,
    });
    server.bind(process.pid);

    // Act
    const answers = [await act(['email.send']), await act(NOTE)];

    // Assert
    expect(answers.map((a) => a.ok)).toEqual([false, false]);
    expect(server.calls.map((c) => [c.name, c.outcome])).toEqual([
      ['email.send', 'refused'],
      ['gap.note', 'refused'],
    ]);
    expect(await gaps()).toEqual([]);
  });

  it('is reviewed with the queries of docs/GAPS.md', async () => {
    // Arrange
    const { conversation, messageN } = await itemChat(60);
    const at = { conversation_id: conversation.id, message_n: messageN, workspace_id: workspace, created_at: '2026-12-10T12:00:00Z' };
    const gap = { ...at, spec_session_id: null, item: null, login: 'persona', would: null, action: null, agent: null, model: null };
    await db
      .insertInto('chat_gaps')
      .values([
        { ...gap, why: 'scope', asked: 'Cambia la hoja de cálculo' },
        { ...gap, why: 'scope', asked: 'cambia la hoja de cálculo', login: 'otra' },
        { ...gap, why: 'rejected', asked: null, action: 'pr.merge' },
        { ...gap, why: 'failed', asked: 'Fuera del rango', created_at: '2027-01-01T12:00:00Z' },
      ])
      .execute();
    const queries = [...readFileSync(resolve('docs/GAPS.md'), 'utf8').matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]!);

    // Act
    const [grouped, each] = await Promise.all(queries.map((query) => sql.raw<Record<string, unknown>>(query).execute(db)));

    // Assert
    expect(grouped!.rows.map((r) => [r.why, r.requested, Number(r.times), Number(r.people), r.workspaces])).toEqual([
      ['rejected', 'pr.merge', 1, 1, ['northwind']],
      ['scope', 'cambia la hoja de cálculo', 2, 2, ['northwind']],
    ]);
    expect(each!.rows.map((r) => r.message)).toEqual(Array(3).fill('Manda el resumen por correo'));
  });

  it('migrates down and up again', async () => {
    // Arrange
    const migration = await import('@platform/db/migrations/0091_chat_gaps.js');

    // Act
    await changingSchema(() => migration.down(db as never));
    await changingSchema(() => migration.up(db as never));

    // Assert
    expect(await gaps()).toEqual([]);
  });
});
