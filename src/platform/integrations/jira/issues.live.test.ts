import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readAll } from '../contract-tests/common.js';
import type { ExternalRef } from '../contract/common.js';
import { fetchTransport, JiraClient } from './client.js';
import { JiraIssues } from './issues.js';

// JiraIssues against a real JIRA Cloud (#501): only with JIRA_TOY_SITE,
// JIRA_TOY_EMAIL, JIRA_TOY_API_TOKEN and JIRA_TOY_PROJECT, a site of JIRA
// for tests, never a product's. It makes an issue in the project, moves
// it, comments, assigns and searches it, and deletes it at the end. The CI
// doesn't have them: it skips.
const SITE = process.env.JIRA_TOY_SITE;
const EMAIL = process.env.JIRA_TOY_EMAIL;
const TOKEN = process.env.JIRA_TOY_API_TOKEN;
const PROJECT = process.env.JIRA_TOY_PROJECT;

describe.skipIf(!SITE || !EMAIL || !TOKEN || !PROJECT)('JiraIssues against a real JIRA', () => {
  const client = new JiraClient(fetchTransport({ site: SITE ?? '', email: EMAIL ?? '', token: TOKEN ?? '' }));
  let issues: JiraIssues;
  let ref: ExternalRef;

  beforeAll(async () => {
    issues = await JiraIssues.connect({ connectionId: 'conn-live', client, site: SITE!, project: PROJECT!, profile: 'personal' });
    const made = await issues.create(
      { title: 'ronin: prueba del adaptador (se borra sola)', body: 'En **CSV**', project: { repo: 'northwind/shoppingcart' }, labels: ['ronin:portal'] },
      `k-live-${Date.now()}`,
    );
    ref = made.ref;
  }, 30_000);

  afterAll(async () => {
    if (ref) await client.request('DELETE', `/rest/api/3/issue/${ref.id}`);
  });

  it('reads it, and finds it among what changed', async () => {
    const work = await issues.get(ref);
    const read = await readAll((c) => issues.changedSince(c), null);

    expect(work).toMatchObject({ title: 'ronin: prueba del adaptador (se borra sola)', body: 'En **CSV**', status: 'open', blocked: false });
    expect(read.items.map((w) => w.ref.id)).toContain(ref.id);
    expect((await issues.changedSince(read.next)).items).toEqual([]);
  }, 30_000);

  it('finds it by its key and by its text, and lists it as assigned to the token', async () => {
    const { key } = await issues.get(ref);
    await issues.assign(ref, issues.actor.identity);

    const byKey = await issues.search(key);
    const byText = await issues.search('prueba adaptador');
    const assigned = await issues.assigned({ first: 100 });
    await issues.assign(ref, null);

    expect(byKey.map((w) => w.ref.id)).toEqual([ref.id]);
    expect(byText.map((w) => w.ref.id)).toContain(ref.id);
    expect(assigned.map((w) => w.ref.id)).toContain(ref.id);
    expect((await issues.get(ref)).assignee).toBeNull();
  }, 30_000);

  it('comments once per key, and reads the comments', async () => {
    const first = await issues.comment(ref, 'Empiezo', 'k-live-1');
    const again = await issues.comment(ref, 'Empiezo', 'k-live-1');

    const comments = await issues.comments(ref);

    expect(again.id).toBe(first.id);
    expect(comments.map((c) => c.body)).toEqual(['Empiezo']);
  }, 30_000);

  it('moves its state, shows the block and takes it off, links a change, and closes it', async () => {
    await issues.reflectState(ref, { state: 'in_progress', blocked: false });
    const moving = await issues.get(ref);
    await issues.reflectState(ref, { state: 'in_review', blocked: true });
    const review = await issues.get(ref);
    await issues.linkChange(ref, { url: 'https://github.com/northwind/shoppingcart/pull/1', title: 'PR de prueba' });
    await issues.reflectState(ref, { state: 'discarded', blocked: false });

    expect(moving).toMatchObject({ status: 'open', blocked: false });
    expect(review).toMatchObject({ status: 'open', blocked: true });
    expect(await issues.get(ref)).toMatchObject({ status: 'closed', closedReason: 'not_planned', blocked: false });
  }, 30_000);
});
