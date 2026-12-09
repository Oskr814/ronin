import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readAll } from '../contract-tests/common.js';
import type { ExternalRef } from '../contract/common.js';
import { fetchTransport, LinearClient } from './client.js';
import { LinearIssues } from './issues.js';

// LinearIssues against a real Linear (#501): only with LINEAR_TOY_API_KEY,
// the key of a workspace of Linear for tests, never a product's. It makes
// an issue in its first team, moves it, comments and assigns it, and
// deletes it at the end. The CI doesn't have the key: it skips.
const KEY = process.env.LINEAR_TOY_API_KEY;

describe.skipIf(!KEY)('LinearIssues against a real Linear', () => {
  const client = new LinearClient(fetchTransport(KEY ?? ''));
  let issues: LinearIssues;
  let viewer: { id: string; name: string };
  let ref: ExternalRef;

  beforeAll(async () => {
    const me = await client.request<{ viewer: { id: string; name: string }; teams: { nodes: Array<{ id: string }> } }>(
      'RoninTest',
      'query RoninTest { viewer { id name } teams(first: 1) { nodes { id } } }',
    );
    viewer = me.viewer;
    const team = me.teams.nodes[0].id;
    issues = new LinearIssues({ connectionId: 'conn-live', client, profile: 'personal', identity: viewer, teamId: team });
    const made = await client.request<{ issueCreate: { issue: { id: string } } }>(
      'RoninTestCreate',
      'mutation RoninTestCreate($team: String!) { issueCreate(input: { teamId: $team, title: "ronin: prueba del adaptador (se borra sola)", description: "En CSV" }) { issue { id } } }',
      { team },
    );
    ref = { connectionId: 'conn-live', kind: 'work', id: made.issueCreate.issue.id };
  });

  afterAll(async () => {
    if (ref) await client.request('RoninTestDelete', 'mutation RoninTestDelete($id: String!) { issueDelete(id: $id) { success } }', { id: ref.id });
  });

  it('reads it, and finds it among what changed', async () => {
    const work = await issues.get(ref);
    const read = await readAll((c) => issues.changedSince(c), null);

    expect(work).toMatchObject({ title: 'ronin: prueba del adaptador (se borra sola)', body: 'En CSV', status: 'open', blocked: false });
    expect(read.items.map((w) => w.ref.id)).toContain(ref.id);
    expect((await issues.changedSince(read.next)).items).toEqual([]);
  });

  // By text it isn't tried here: Linear indexes a new issue for its search
  // up to minutes later.
  it('finds it by its identifier, and lists it as assigned to the key (#501)', async () => {
    const { key } = await issues.get(ref);
    await issues.assign(ref, viewer);

    const byKey = await issues.search(key);
    const assigned = await issues.assigned({ first: 250 });
    await issues.assign(ref, null);

    expect(byKey.map((w) => w.ref.id)).toEqual([ref.id]);
    expect(assigned.map((w) => w.ref.id)).toContain(ref.id);
  });

  it('moves its state, shows the block and takes it off, and closes it', async () => {
    await issues.reflectState(ref, { state: 'in_progress', blocked: false });
    const moving = await issues.get(ref);
    await issues.reflectState(ref, { state: 'in_progress', blocked: true });
    const blocked = await issues.get(ref);
    await issues.reflectState(ref, { state: 'in_progress', blocked: false });
    await issues.reflectState(ref, { state: 'done', blocked: false });

    expect(moving).toMatchObject({ status: 'open', blocked: false });
    expect(blocked).toMatchObject({ blocked: true, stateName: moving.stateName });
    expect(await issues.get(ref)).toMatchObject({ status: 'closed', closedReason: 'completed', blocked: false });
  });

  it('comments once per key, and assigns and unassigns', async () => {
    const first = await issues.comment(ref, 'Empiezo', 'k-live-1');
    const again = await issues.comment(ref, 'Empiezo', 'k-live-1');
    await issues.assign(ref, viewer);
    const assigned = await issues.get(ref);
    await issues.assign(ref, null);

    expect(again.id).toBe(first.id);
    expect(assigned.assignee?.id).toBe(viewer.id);
    expect((await issues.get(ref)).assignee).toBeNull();
  });

  it('reads its comments, the oldest first, with who wrote them (#501, B5b)', async () => {
    await issues.comment(ref, 'Sigo', 'k-live-2');

    const comments = await issues.comments(ref);
    const last = await issues.comments(ref, { last: 1 });

    expect(comments.map((c) => c.body)).toEqual([expect.stringContaining('Empiezo'), expect.stringContaining('Sigo')]);
    expect(comments.every((c) => c.author === viewer.name && c.createdAt instanceof Date)).toBe(true);
    expect(last.map((c) => c.body)).toEqual([expect.stringContaining('Sigo')]);
  });
});
