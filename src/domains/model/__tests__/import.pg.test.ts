import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { openBlock } from '@domains/model/work/blocks.js';
import type { GithubIssue, GithubPr, Snapshot } from '../types.js';
import { useGithubIssues } from '@domains/workspaces/connections.js';
import { runModelImport, type ImportOptions } from '../run.js';
import { seedWorkspace } from '@domains/workspaces/testing.js';

// The import to the model (#501, §8 step 1) against a real Postgres, with
// GitHub's read replaced by an invented snapshot.
describe.skipIf(!TEST_DATABASE_URL)('the import to the own model', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));

  beforeEach(async () => {
    for (const table of [
      'sync_cursors',
      'events',
      'blocks',
      'outbox',
      'external_refs',
      'tasks',
      'changes',
      'works',
      'requests',
      'projects',
      'agent_grants',
      'workspace_agents',
      'workspace_members',
      'workspaces',
      'connections',
      'identity_accounts',
      'users',
      'repo_state',
      'portal_requests',
      'portal_users',
      'commands',
    ] as const) {
      await db.deleteFrom(table).execute();
    }
    // The workspace and its projects, made by hand (#662): the import doesn't make them.
    await seedWorkspace(db, repos);
  });

  afterAll(async () => drop());

  const REPO = 'acme/tienda';
  const repos: RepoEntry[] = [
    {
      productRepo: REPO,
      productRepoPath: '/repos/tienda',
      claudeConfigDir: '/claude/.claude-acme',
      linear: { apiKeyEnv: 'LINEAR_API_KEY_ACME' },
      model: { import: true },
    },
    // '': Claude Code's default account, whatever CLAUDE_CONFIG_DIR the shell has.
    { productRepo: 'acme/web', productRepoPath: '/repos/web', claudeConfigDir: '' },
  ];

  const T0 = '2026-10-20T10:00:00Z';
  const issue = (number: number, over: Partial<GithubIssue> = {}): GithubIssue => ({
    number,
    title: `Issue ${number}`,
    url: `https://github.com/${REPO}/issues/${number}`,
    body: '',
    state: 'OPEN',
    createdAt: T0,
    updatedAt: T0,
    closedAt: null,
    labels: ['ronin', 'ronin:issue-fix', 'ronin:in-progress'],
    assignees: ['ana'],
    comments: [],
    ...over,
  });

  const pr = (number: number, over: Partial<GithubPr> = {}): GithubPr => ({
    number,
    title: `PR ${number}`,
    url: `https://github.com/${REPO}/pull/${number}`,
    body: '',
    state: 'OPEN',
    isDraft: false,
    headRefName: `ronin/10/slice-${number - 20}`,
    headRefOid: `sha${number}`,
    createdAt: T0,
    updatedAt: T0,
    labels: [],
    comments: [],
    ...over,
  });

  const body = '## Slices\n\n- [x] Slice 1: Modelo — PR: #21\n- [ ] Slice 2: Pantalla — PR: #22\n';
  const snapshot = (over: { issues?: GithubIssue[]; prs?: GithubPr[] } = {}): Snapshot => ({
    repo: REPO,
    issues: over.issues ?? [
      issue(10, { body, comments: [{ author: 'linear', body: '<!-- linear-linkback -->\n<a href="https://linear.app/acme/issue/ENG-5/x">ENG-5</a>' }] }),
      issue(11, { assignees: ['ronin-bot'], labels: ['ronin', 'ronin:ready'] }),
    ],
    prs: over.prs ?? [pr(21, { state: 'MERGED' }), pr(22, { labels: ['ronin:auto-merge'] })],
  });

  const run = (snap: Snapshot, at: string, extra: Partial<ImportOptions> = {}) =>
    runModelImport(db, {
      repo: REPO,
      repos,
      admins: ['carla'],
      roninLogin: 'ronin-bot',
      now: () => new Date(at),
      read: async () => ({ snapshot: snap, calls: 1 }),
      ...extra,
    });

  const count = async (table: 'events' | 'works' | 'tasks' | 'changes' | 'external_refs' | 'users' | 'connections' | 'blocks') =>
    Number(
      (
        await db
          .selectFrom(table)
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .executeTakeFirstOrThrow()
      ).n,
    );

  // #501, plan B, B1: the key and the description are the work's, and follow the tracker.
  it('keeps the key and description of each work, and a description edited after is not a difference', async () => {
    await run(snapshot(), '2026-10-21T00:00:00Z');
    const [ten] = snapshot().issues;

    const again = await run(snapshot({ issues: [{ ...ten, body: `${ten.body}\nMás contexto.` }, ...snapshot().issues.slice(1)] }), '2026-10-21T01:00:00Z');

    const works = await db.selectFrom('works').select(['key', 'body']).orderBy('key').execute();
    expect(works).toEqual([
      { key: 'acme/tienda#10', body: `${body}\nMás contexto.` },
      { key: 'acme/tienda#11', body: '' },
    ]);
    expect(again.diffs).toEqual([]);
  });

  it('builds its connections and people once, in the workspace someone made (#662)', async () => {
    await run(snapshot(), '2026-10-21T00:00:00Z');
    await run(snapshot(), '2026-10-21T01:00:00Z');

    const connections = await db
      .selectFrom('connections')
      .select(['integration', 'name', 'roles', 'actor_profile', 'credential_sealed'])
      .orderBy('name')
      .execute();
    const members = await db
      .selectFrom('workspace_members')
      .innerJoin('users', 'users.id', 'workspace_members.user_id')
      .select(['users.name', 'role'])
      .orderBy('users.name')
      .execute();
    const workspace = await db.selectFrom('workspaces').select(['slug', 'default_agent_connection_id']).executeTakeFirstOrThrow();
    expect(connections).toEqual([
      { integration: 'claude', name: 'Claude · acme', roles: ['agent'], actor_profile: null, credential_sealed: null },
      { integration: 'claude', name: 'Claude · default', roles: ['agent'], actor_profile: null, credential_sealed: null },
      { integration: 'github', name: 'GitHub', roles: ['issues', 'code'], actor_profile: 'service_account', credential_sealed: null },
      { integration: 'linear', name: 'Linear · LINEAR_API_KEY_ACME', roles: ['issues'], actor_profile: 'personal', credential_sealed: null },
    ]);
    expect(members).toEqual([
      { name: 'ana', role: 'member' },
      { name: 'carla', role: 'admin' },
    ]);
    expect(workspace.slug).toBe('default');
    expect(workspace.default_agent_connection_id).not.toBeNull();
    expect((await db.selectFrom('projects').select('repo').orderBy('repo').execute()).map((p) => p.repo)).toEqual(['acme/tienda', 'acme/web']);
  });

  // #713: a workspace's repos carry the key of its Linear connection, LINEAR_API_KEY_CONNECTION_<id>.
  it('ties the works to the Linear connection made in Ajustes, without a copy named after its key', async () => {
    const linear = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear · acme', roles: ['issues'], actor_profile: 'personal', config: JSON.stringify({ org: 'acme' }) })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const fromWorkspace = repos.map((r) => (r.linear ? { ...r, linear: { apiKeyEnv: `LINEAR_API_KEY_CONNECTION_${linear}` } } : r));

    await run(snapshot(), '2026-10-21T00:00:00Z', { repos: fromWorkspace });

    const linears = await db.selectFrom('connections').select('id').where('integration', '=', 'linear').execute();
    const ref = await db.selectFrom('external_refs').select('connection_id').where('external_id', '=', 'ENG-5').executeTakeFirstOrThrow();
    expect(linears.map((c) => c.id)).toEqual([linear]);
    expect(ref.connection_id).toBe(linear);
  });

  // #501: the workspace's issues are chosen by hand, in Ajustes → Workspaces.
  it("leaves the workspace's issues for someone to choose, and keeps the one chosen", async () => {
    await run(snapshot(), '2026-10-21T00:00:00Z');
    const before = await db.selectFrom('workspaces').select(['issues_connection_id', 'code_connection_id']).executeTakeFirstOrThrow();
    await useGithubIssues(db, 'carla');

    await run(snapshot(), '2026-10-21T01:00:00Z');

    const after = await db.selectFrom('workspaces').select(['issues_connection_id', 'code_connection_id']).executeTakeFirstOrThrow();
    const chosen = await db.selectFrom('events').select(['kind', 'payload']).where('kind', '=', 'workspace.issues_chosen').execute();
    expect(before.issues_connection_id).toBeNull();
    expect(before.code_connection_id).not.toBeNull();
    expect(after.issues_connection_id).toBe(before.code_connection_id);
    expect(chosen).toEqual([{ kind: 'workspace.issues_chosen', payload: { by: 'carla', integration: 'github' } }]);
  });

  it('does not use GitHub Issues without a workspace, or when its code is not GitHub', async () => {
    await db.deleteFrom('projects').execute();
    await db.deleteFrom('workspace_agents').execute();
    await db.deleteFrom('workspaces').execute();
    const without = await useGithubIssues(db, 'carla').catch((error: Error) => error.message);
    await seedWorkspace(db, repos);
    await run(snapshot(), '2026-10-21T00:00:00Z');
    await db.updateTable('connections').set({ integration: 'gitlab' }).where('integration', '=', 'github').execute();

    const notGithub = await useGithubIssues(db, 'carla').catch((error: Error) => error.message);

    expect(without).toContain('falta decir en qué workspace');
    expect(notGithub).toContain('no es de GitHub');
  });

  // #610: what's set in Ajustes → Integraciones stays; the import ran every hour and put the .env's token back.
  it("keeps the GitHub App set from Ajustes, and doesn't bring back a token taken away there", async () => {
    await run(snapshot(), '2026-10-21T00:00:00Z');
    const app = { appId: '1', slug: 'ronin-tienda', installationId: '2', botId: '3' };
    await db
      .updateTable('connections')
      .set({
        credential_kind: 'app',
        actor_profile: 'app',
        credential_sealed: 'sellado',
        config: JSON.stringify({ importKey: 'github', app, login: 'ronin-tienda[bot]' }),
      })
      .where('integration', '=', 'github')
      .execute();

    await run(snapshot(), '2026-10-21T01:00:00Z');

    const kept = await db
      .selectFrom('connections')
      .select(['credential_kind', 'actor_profile', 'credential_sealed', 'config'])
      .where('integration', '=', 'github')
      .executeTakeFirstOrThrow();
    expect(kept).toEqual({
      credential_kind: 'app',
      actor_profile: 'app',
      credential_sealed: 'sellado',
      config: { importKey: 'github', app, login: 'ronin-tienda[bot]' },
    });

    await db
      .updateTable('connections')
      .set({ credential_kind: 'token', actor_profile: 'service_account', credential_sealed: null, config: JSON.stringify({ importKey: 'github' }) })
      .where('integration', '=', 'github')
      .execute();
    await run(snapshot(), '2026-10-21T02:00:00Z');

    const cleared = await db.selectFrom('connections').select('config').where('integration', '=', 'github').executeTakeFirstOrThrow();
    expect(cleared.config.tokenEnv).toBeUndefined();
  });

  it("in personal mode, GitHub's connection writes as the dev (#503)", async () => {
    await run(snapshot(), '2026-10-21T00:00:00Z', { personal: true });

    const github = await db.selectFrom('connections').select('actor_profile').where('integration', '=', 'github').executeTakeFirstOrThrow();

    expect(github.actor_profile).toBe('personal');
  });

  it('imports the works with their tasks, changes and refs, and a second pass writes nothing', async () => {
    const first = await run(snapshot(), '2026-10-21T00:00:00Z');
    const events = await count('events');

    const second = await run(snapshot(), '2026-10-21T01:00:00Z');

    const works = await db.selectFrom('works').select(['title', 'origin', 'state', 'responsible_user_id']).orderBy('title').execute();
    const tasks = await db.selectFrom('tasks').select(['position', 'state', 'change_id']).orderBy('position').execute();
    const refs = await db.selectFrom('external_refs').select(['entity_type', 'kind', 'external_id']).orderBy('external_id').execute();
    expect(first.firstPass).toBe(true);
    expect(works.map((w) => [w.title, w.origin, w.state, w.responsible_user_id !== null])).toEqual([
      ['Issue 10', 'assigned', 'in_review', true],
      ['Issue 11', 'spec', 'ready', false],
    ]);
    expect(tasks.map((t) => [t.position, t.state, t.change_id !== null])).toEqual([
      [1, 'merged', true],
      [2, 'in_review', true],
    ]);
    expect(refs).toEqual([
      { entity_type: 'work', kind: 'work', external_id: 'ENG-5' },
      { entity_type: 'work', kind: 'work', external_id: 'acme/tienda#10' },
      { entity_type: 'work', kind: 'work', external_id: 'acme/tienda#11' },
      { entity_type: 'change', kind: 'change', external_id: 'acme/tienda#21' },
      { entity_type: 'change', kind: 'change', external_id: 'acme/tienda#22' },
    ]);
    expect(await count('events')).toBe(events);
    expect(second.diffs).toEqual([]);
    expect(Object.values(second.counts).every((c) => c.created === 0 && c.updated === 0 && c.removed === 0)).toBe(true);
    expect(second.cursor.matchingSince).toBe('2026-10-21T01:00:00.000Z');
  });

  // #688: a repo whose workspace has its own GitHub: its works go under that connection, the ones it had too.
  it("takes a repo's works under its workspace's own GitHub, and moves there the ones it had, without doubling them", async () => {
    await run(snapshot(), '2026-10-21T00:00:00Z');
    const contoso = (
      await db
        .insertInto('connections')
        .values({
          integration: 'github',
          name: 'GitHub · Contoso',
          roles: ['issues', 'code'],
          actor_profile: 'service_account',
          credential_kind: 'app',
          config: '{}',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'contoso', name: 'Contoso', code_connection_id: contoso, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.updateTable('projects').set({ workspace_id: workspace }).where('repo', '=', REPO).execute();
    const works = await count('works');
    const ten = await db
      .selectFrom('external_refs')
      .select(['entity_id', 'connection_id'])
      .where('external_id', '=', 'acme/tienda#10')
      .executeTakeFirstOrThrow();
    const pending = (
      await db
        .insertInto('outbox')
        .values({
          connection_id: ten.connection_id,
          operation: 'issues.reflectState',
          payload: JSON.stringify({ ref: { id: 'acme/tienda#10', kind: 'work', connectionId: ten.connection_id } }),
          idempotency_key: 'reflect:10',
          acting_as: 'service_account',
          entity_type: 'work',
          entity_id: ten.entity_id,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;

    await run(snapshot({ issues: [...snapshot().issues, issue(12, { labels: ['ronin', 'ronin:ready'] })] }), '2026-10-21T01:00:00Z');

    const refs = await db
      .selectFrom('external_refs')
      .select(['external_id', 'connection_id'])
      .where('external_id', 'like', `${REPO}#%`)
      .orderBy('external_id')
      .execute();
    expect(refs.map((r) => r.external_id)).toEqual(['acme/tienda#10', 'acme/tienda#11', 'acme/tienda#12', 'acme/tienda#21', 'acme/tienda#22']);
    expect(new Set(refs.map((r) => r.connection_id))).toEqual(new Set([contoso]));
    expect(await count('works')).toBe(works + 1);
    const write = await db.selectFrom('outbox').select(['connection_id', 'payload']).where('id', '=', pending).executeTakeFirstOrThrow();
    expect([write.connection_id, (write.payload as { ref: { connectionId: string } }).ref.connectionId]).toEqual([contoso, contoso]);
  });

  it("doesn't take the state of a work it already has from its labels: they are the model's reflection (B2c)", async () => {
    await run(snapshot(), '2026-10-21T00:00:00Z');
    const done = snapshot({
      issues: [
        issue(10, { body, labels: ['ronin', 'ronin:issue-fix', 'ronin:done'], updatedAt: '2026-10-21T00:30:00Z' }),
        issue(11, { assignees: ['ronin-bot'], labels: ['ronin', 'ronin:ready'] }),
      ],
    });

    const result = await run(done, '2026-10-21T01:00:00Z');

    expect(result.diffs).toEqual([]);
    expect((await db.selectFrom('works').select('state').where('title', '=', 'Issue 10').executeTakeFirstOrThrow()).state).toBe('in_review');
    expect(result.cursor.matchingSince).toBe('2026-10-21T01:00:00.000Z');
  });

  it("notes what a person changed on GitHub as one difference, and a mismatch when GitHub didn't move since the last pass", async () => {
    await run(snapshot(), '2026-10-21T00:00:00Z');
    const renamed = snapshot({
      issues: [
        issue(10, { title: 'El total', body, labels: ['ronin', 'ronin:issue-fix', 'ronin:in-progress'], updatedAt: '2026-10-21T00:30:00Z' }),
        issue(11, { assignees: ['ronin-bot'], labels: ['ronin', 'ronin:ready'] }),
      ],
    });

    const drift = await run(renamed, '2026-10-21T01:00:00Z');
    await db.updateTable('works').set({ title: 'Otro' }).where('title', '=', 'El total').execute();
    const mismatch = await run(renamed, '2026-10-21T02:00:00Z');

    expect(drift.diffs.map((d) => [d.what, d.class, d.expected])).toEqual([['work.fields', 'drift', { title: 'El total' }]]);
    expect(mismatch.diffs.map((d) => [d.what, d.class, d.expected, d.found])).toEqual([['work.fields', 'mismatch', { title: 'El total' }, { title: 'Otro' }]]);
    expect(mismatch.cursor).toMatchObject({ matchingSince: null, lastMismatchAt: '2026-10-21T02:00:00.000Z' });
  });

  it("brings a work's ronin:blocked with repo_state's reason, and then leaves the block to the model", async () => {
    await db
      .insertInto('repo_state')
      .values({
        repo: REPO,
        kind: 'block',
        key: '10',
        value: JSON.stringify({ reason: 'Los checks fallan tres veces', url: 'https://example.invalid', at: '2026-10-20T12:00:00.000Z' }),
      })
      .execute();

    const blocked = (labels: string[], updatedAt: string) => snapshot({ issues: [issue(10, { body, labels, updatedAt })] });

    await run(blocked(['ronin', 'ronin:issue-fix', 'ronin:blocked'], T0), '2026-10-21T00:00:00Z');
    const open = await db.selectFrom('blocks').select(['reason', 'detail', 'resolved_at']).execute();
    const state = (await db.selectFrom('works').select('state').executeTakeFirstOrThrow()).state;
    await run(blocked(['ronin', 'ronin:issue-fix', 'ronin:in-progress'], '2026-10-21T00:30:00Z'), '2026-10-21T01:00:00Z');

    const after = await db.selectFrom('blocks').select(['reason', 'resolved_at']).execute();
    expect(open).toEqual([{ reason: 'labeled', detail: 'Los checks fallan tres veces', resolved_at: null }]);
    expect(state).toBe('in_review');
    expect(after).toEqual([{ reason: 'labeled', resolved_at: null }]);
  });

  it("leaves alone a block GitHub doesn't show, the quota's, without a difference", async () => {
    await run(snapshot(), '2026-10-21T00:00:00Z');
    const { id } = await db.selectFrom('works').select('id').where('title', '=', 'Issue 10').executeTakeFirstOrThrow();
    await openBlock(
      db,
      { source: 'tick' },
      { on: { type: 'work', id }, reason: 'quota_exhausted', detail: null, unblock: { resolveAt: '2026-10-21T05:00:00.000Z' } },
    );

    const result = await run(snapshot(), '2026-10-21T01:00:00Z');

    const open = await db.selectFrom('blocks').select('reason').where('entity_id', '=', id).where('resolved_at', 'is', null).execute();
    expect(result.diffs.filter((d) => d.what === 'work.blocks')).toEqual([]);
    expect(open).toEqual([{ reason: 'quota_exhausted' }]);
  });

  it('does not undo the state and the ronin:blocked the model decided, nor its attempts and runner', async () => {
    await run(snapshot(), '2026-10-21T00:00:00Z');
    const { id, state } = await db.selectFrom('works').select(['id', 'state']).where('title', '=', 'Issue 10').executeTakeFirstOrThrow();
    await db.updateTable('works').set({ state: 'done', attempts: 2, runner_id: 'servidor' }).where('id', '=', id).execute();
    await openBlock(db, { source: 'tick' }, { on: { type: 'work', id }, reason: 'labeled', detail: 'Los checks fallan', unblock: {} });

    const result = await run(snapshot(), '2026-10-21T01:00:00Z');

    const after = await db.selectFrom('works').select(['state', 'attempts', 'runner_id']).where('id', '=', id).executeTakeFirstOrThrow();
    const open = await db.selectFrom('blocks').select('reason').where('entity_id', '=', id).where('resolved_at', 'is', null).execute();
    expect(state).toBe('in_review');
    expect(after).toEqual({ state: 'done', attempts: 2, runner_id: 'servidor' });
    expect(open).toEqual([{ reason: 'labeled' }]);
    expect(result.diffs.filter((d) => d.ref.endsWith('#10'))).toEqual([]);
  });

  it("leaves a work's tasks to the model: a checklist edited by hand changes nothing, without a difference (B3)", async () => {
    await run(snapshot(), '2026-10-21T00:00:00Z');
    const edited = '## Slices\n\n- [x] Slice 1: Modelo — PR: #21\n- [x] Slice 2: Otra cosa — PR: #22\n- [ ] Slice 3: De más — PR: _pending_\n';

    const result = await run(
      snapshot({
        issues: [issue(10, { body: edited, updatedAt: '2026-10-21T00:30:00Z' }), issue(11, { assignees: ['ronin-bot'], labels: ['ronin', 'ronin:ready'] })],
      }),
      '2026-10-21T01:00:00Z',
    );

    const tasks = await db.selectFrom('tasks').select(['position', 'title', 'state']).orderBy('position').execute();
    expect(tasks).toEqual([
      { position: 1, title: 'Modelo', state: 'merged' },
      { position: 2, title: 'Pantalla', state: 'in_review' },
    ]);
    expect(result.diffs.filter((d) => d.what === 'work.tasks')).toEqual([]);
  });

  it("in personal mode brings only what the dev delegated and its PRs, not a team ronin's issues (#592)", async () => {
    const team = snapshot({
      issues: [
        issue(10, { body }),
        issue(11, { assignees: ['ronin-bot'], labels: ['ronin', 'ronin:ready'] }),
        issue(12, { labels: ['ronin', 'ronin:in-progress'] }),
      ],
      prs: [pr(21, { state: 'MERGED' }), pr(22), pr(30, { headRefName: 'ronin/12/slice-1' })],
    });

    await run(team, '2026-10-21T00:00:00Z', { personal: true, adopt: [10] });
    const first = await db.selectFrom('external_refs').select('external_id').orderBy('external_id').execute();
    await run(team, '2026-10-21T01:00:00Z', { personal: true });

    const refs = (await db.selectFrom('external_refs').select('external_id').orderBy('external_id').execute()).map((r) => r.external_id);
    expect(first.map((r) => r.external_id)).toEqual(refs);
    expect(refs).toEqual(['acme/tienda#10', 'acme/tienda#21', 'acme/tienda#22']);
  });

  it('blocks a work with no person responsible', async () => {
    await run(snapshot(), '2026-10-21T00:00:00Z');

    const blocks = await db
      .selectFrom('blocks')
      .innerJoin('works', 'works.id', 'blocks.entity_id')
      .select(['works.title', 'blocks.reason'])
      .where('blocks.resolved_at', 'is', null)
      .execute();

    expect(blocks).toEqual([{ title: 'Issue 11', reason: 'missing_responsible' }]);
  });

  it("copies the portal's requests and ties a portal work to its own", async () => {
    await db
      .insertInto('portal_users')
      .values({ id: 'u1', email: 'persona@example.com', data: JSON.stringify({ name: 'Persona' }) })
      .execute();

    await db
      .insertInto('portal_requests')
      .values({
        number: 7,
        user_id: 'u1',
        repo: REPO,
        status: 'fixing',
        created_at: T0,
        updated_at: T0,
        data: JSON.stringify({
          number: 7,
          title: 'El total no suma',
          issue: { number: 12, url: 'x' },
          devDecision: { kind: 'approved', by: 'ana', at: T0, token: 'sellado' },
        }),
      })
      .execute();
    const portal = snapshot({ issues: [issue(12, { labels: ['ronin', 'ronin:portal', 'ronin:issue-fix', 'ronin:in-progress'] })], prs: [] });

    await run(portal, '2026-10-21T00:00:00Z');

    const request = await db.selectFrom('requests').selectAll().executeTakeFirstOrThrow();
    const work = await db.selectFrom('works').select(['origin', 'request_id']).executeTakeFirstOrThrow();
    expect(request).toMatchObject({
      channel: 'portal',
      legacy_portal_number: 7,
      requester_id: 'u1',
      requester_name: 'Persona',
      title: 'El total no suma',
      state: 'fixing',
    });
    expect(request.data).toMatchObject({ devDecision: { kind: 'approved', by: 'ana', at: T0 } });
    expect(JSON.stringify(request.data)).not.toContain('sellado');
    expect(work).toEqual({ origin: 'request', request_id: request.id });
  });

  it('saves nothing on a dry run', async () => {
    const [events, connections] = [await count('events'), await count('connections')];

    const result = await run(snapshot(), '2026-10-21T00:00:00Z', { dryRun: true });

    expect(result.counts.works.created).toBe(2);
    expect(await count('works')).toBe(0);
    expect(await count('events')).toBe(events);
    expect(await count('connections')).toBe(connections);
  });

  // #662: the workspaces and their projects are made by hand, never by the import.
  it('makes no workspace, and refuses a repo that is in none', async () => {
    await db.deleteFrom('projects').where('repo', '=', REPO).execute();

    const refused = await run(snapshot(), '2026-10-21T00:00:00Z').catch((error: Error) => error.message);

    expect(refused).toContain('no está en ningún workspace');
    expect((await db.selectFrom('workspaces').select('slug').execute()).map((w) => w.slug)).toEqual(['default']);
  });
});
