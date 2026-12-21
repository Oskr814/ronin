import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { openConversation, startConversation } from '../store.js';
import { chatOriginOf } from '../actions/origin.js';

// Where an issue the chat created comes from (#1146): the workspace's
// conversation whose card made it, only for whose it is.

const REPO = 'northwind/shoppingcart';

describe.skipIf(!TEST_DATABASE_URL)('the conversation an issue comes from', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let workspace = '';

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    workspace = (await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
  });

  afterAll(async () => {
    await drop();
  });

  // A card of `conversation` that made `ids`, as confirming it leaves it.
  async function made(conversation: string, ids: string[], status = 'done') {
    const created = ids.map((id, index) => ({ index, id, ref: `#${id.split('#')[1]}`, title: 'Envío gratis', url: 'https://github.com/x' }));
    await db
      .insertInto('chat_actions')
      .values({
        conversation_id: conversation,
        message_n: null,
        repo: REPO,
        item: `workspace:${workspace}`,
        name: 'issues.create',
        action: 'new-issue',
        input: '{}',
        asked_by: 'persona',
        status,
        result: JSON.stringify({ created }),
      })
      .execute();
  }

  it('finds the workspace’s conversation that created it, for whose it is', async () => {
    // Arrange
    const own = await startConversation(db, { workspaceId: workspace, owner: 'persona', repo: REPO, text: 'Ideas para el envío' });
    await made(own.id, [`${REPO}#41`, `${REPO}#42`]);

    // Act
    const found = await chatOriginOf(db, `${REPO}#42`, 'persona');
    const other = await chatOriginOf(db, `${REPO}#42`, 'otra-persona');
    const none = await chatOriginOf(db, `${REPO}#43`, 'persona');

    // Assert
    expect(found).toEqual({ conversation: own.id, title: 'Ideas para el envío' });
    expect(other).toBeNull();
    expect(none).toBeNull();
  });

  it('finds one a card made before failing (#959)', async () => {
    // Arrange
    const own = await startConversation(db, { workspaceId: workspace, owner: 'persona', repo: REPO, text: 'Retiro en tienda' });
    await made(own.id, [`${REPO}#51`], 'failed');

    // Act
    const found = await chatOriginOf(db, `${REPO}#51`, 'persona');

    // Assert
    expect(found?.conversation).toBe(own.id);
  });

  it('leaves out an item’s conversation: the issue says it already («Sale de #27»)', async () => {
    // Arrange
    const shared = await openConversation(db, REPO, { item: `${REPO}#27`, kind: 'change', related: [] });
    await made(shared.id, [`${REPO}#61`]);

    // Act
    const found = await chatOriginOf(db, `${REPO}#61`, 'persona');

    // Assert
    expect(found).toBeNull();
  });
});
