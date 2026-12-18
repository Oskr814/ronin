import { describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { Db } from '@platform/db/db.js';
import { blockOf } from '../blocked.js';
import { newConversation, REPO } from './helpers.js';

// Whether the work a conversation is about waits on a person, as its agent
// reads it before each turn (#1085).

// The repo's workspace and project, made once per test.
async function projectOf(db: Db): Promise<{ github: string; workspace: string; project: string }> {
  const found = await db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .select(['projects.id as project', 'workspaces.id as workspace', 'workspaces.issues_connection_id as github'])
    .where('projects.repo', '=', REPO)
    .executeTakeFirst();
  if (found) return { ...found, github: found.github! };

  const github = (
    await db
      .insertInto('connections')
      .values({ integration: 'github', name: 'github', roles: ['issues', 'code'], actor_profile: 'service_account', config: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  const workspace = (
    await db
      .insertInto('workspaces')
      .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', issues_connection_id: github })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  const project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;

  return { github, workspace, project };
}

async function blockedWork(db: Db, key: string, block: { reason: string; cause: string | null; detail: string | null; resolved?: boolean }) {
  const { github, workspace, project } = await projectOf(db);
  const work = (
    await db
      .insertInto('works')
      .values({ workspace_id: workspace, project_id: project, key, title: key, origin: 'assigned', state: 'in_progress', options: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  await db
    .insertInto('external_refs')
    .values({ entity_type: 'work', entity_id: work, connection_id: github, kind: 'work', external_id: key, url: null })
    .execute();
  await db
    .insertInto('blocks')
    .values({
      entity_type: 'work',
      entity_id: work,
      reason: block.reason,
      cause: block.cause,
      detail: block.detail,
      unblock: '{}',
      created_at: '2026-12-10T09:00:00Z',
      resolved_at: block.resolved ? new Date('2026-12-11T09:00:00Z') : null,
    })
    .execute();
}

describe.skipIf(!TEST_DATABASE_URL)("a conversation's block", () => {
  const db = useTestDb(['conversations', 'blocks', 'external_refs', 'works', 'projects', 'workspaces', 'connections']);

  it('is the open block of its issue, with its cause, why and since when', async () => {
    // Arrange
    const conversation = await newConversation(db());
    const [{ item }] = await db().selectFrom('conversation_items').select('item').where('conversation_id', '=', conversation.id).execute();
    await blockedWork(db(), item, { reason: 'labeled', cause: 'needs_info', detail: 'Falta saber si el descuento se suma al cupón.' });

    // Act
    const block = await blockOf(db(), conversation);

    // Assert
    expect(block).toEqual({ item, cause: 'needs_info', why: 'Falta saber si el descuento se suma al cupón.', since: '2026-12-10T09:00:00.000Z' });
  });

  it('is none once resolved, or when what holds it is not a person', async () => {
    // Arrange
    const resolved = await newConversation(db());
    const other = await newConversation(db());
    const itemOf = async (id: string) =>
      (await db().selectFrom('conversation_items').select('item').where('conversation_id', '=', id).executeTakeFirstOrThrow()).item;
    await blockedWork(db(), await itemOf(resolved.id), { reason: 'labeled', cause: 'needs_info', detail: null, resolved: true });
    await blockedWork(db(), await itemOf(other.id), { reason: 'quota_exhausted', cause: null, detail: null });

    // Act
    const blocks = [await blockOf(db(), resolved), await blockOf(db(), other)];

    // Assert
    expect(blocks).toEqual([null, null]);
  });

  it('is none for a workspace conversation', async () => {
    // Act
    const block = await blockOf(db(), { id: '00000000-0000-0000-0000-000000000000', repo: null });

    // Assert
    expect(block).toBeNull();
  });
});
