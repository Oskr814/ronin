import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { startChatActions, type ChatActions } from '@domains/chat/actions/session.js';
import { askedOf } from '../conversation.js';
import { addMessage, createSession, listMessages } from '../store.js';
import { newSession, REPO } from './conversation-helpers.js';

// What was asked for in a spec's conversation and ronin couldn't do (#1143):
// kept as the chat's, with the spec's session and the message that asked.

describe.skipIf(!TEST_DATABASE_URL)('what ronin could not do in a spec', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let acting: ChatActions | null = null;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterEach(async () => {
    await acting?.server.close();
    acting = null;
  });

  afterAll(async () => {
    await drop();
  });

  // What ronin-act sends.
  async function act(name: string, input: object): Promise<number> {
    const res = await fetch(`${acting!.server.url}/actions/${name}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${acting!.server.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });

    return res.status;
  }

  it('keeps what was noted and what was refused, also when the page offered nothing', async () => {
    // Arrange
    const session = await createSession(db, newSession({ item: `${REPO}#30` }));
    const n = await addMessage(db, session, { author: 'persona', text: 'Manda el resumen', status: 'taken' });
    acting = await startChatActions({ repo: REPO, label: 'spec', db, by: { agent: 'claude', model: null }, fromRun: () => true });
    acting.server.bind(process.pid);
    acting.asking(askedOf(await listMessages(db, session.id), session.id, n + 1));

    // Act
    const statuses = [await act('gap.note', { asked: 'Manda el resumen', why: 'scope' }), await act('spec.approve', {})];

    // Assert
    const rows = await db.selectFrom('chat_gaps').selectAll().orderBy('created_at').execute();
    const where = { conversation_id: null, spec_session_id: session.id, item: `${REPO}#30`, message_n: n, login: 'persona', agent: 'claude' };
    expect(statuses).toEqual([200, 400]);
    expect(rows).toMatchObject([
      { ...where, why: 'scope', asked: 'Manda el resumen', action: null },
      { ...where, why: 'rejected', asked: null, action: 'spec.approve' },
    ]);
  });
});
