import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { JiraClient } from '@platform/integrations/jira/client.js';
import { JiraIssues } from '@platform/integrations/jira/issues.js';
import { JiraSimulator } from '@platform/integrations/jira/simulator.js';
import { LinearClient } from '@platform/integrations/linear/client.js';
import { LinearIssues } from '@platform/integrations/linear/issues.js';
import { LinearSimulator } from '@platform/integrations/linear/simulator.js';
import { dispatchOutbox } from '../outbox/outbox.js';
import { assignmentOf, assignWaiting } from '../responsible.js';
import { ModelWrites } from '../writes.js';

// Who a delegated work is assigned to in JIRA and Linear (#1371), from the
// delegation to what each tracker ends up showing. Invented people.
describe.skipIf(!TEST_DATABASE_URL).each(['jira', 'linear'] as const)('the responsible of a work in %s', (tracker) => {
  const REPO = 'contoso/contoso';
  let db: Db;
  let drop: () => Promise<void>;
  let issues: IssuesIntegration;
  let ana: { id: string; login: string };
  let luis: { id: string; login: string };
  let anaUser: string;
  let connection: string;
  let work: string;
  let ref: ExternalRef;
  // The tracker as a person changes it.
  let world: { assign: (id: string | null) => void; assignee: () => string | null; forget: (id: string) => void };

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['outbox', 'events', 'blocks', 'external_refs', 'tasks', 'changes', 'works', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    for (const table of ['person_accounts', 'identity_accounts', 'users'] as const) await db.deleteFrom(table).execute();

    connection = (
      await db
        .insertInto('connections')
        .values({ integration: tracker, name: tracker, roles: ['issues'], actor_profile: 'personal', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const { id: workspace } = await db
      .insertInto('workspaces')
      .values({ slug: 'contoso', name: 'Contoso', issues_scope: '{}', issues_connection_id: connection })
      .returning('id')
      .executeTakeFirstOrThrow();
    const { id: project } = await db
      .insertInto('projects')
      .values({ workspace_id: workspace, repo: REPO, config: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();

    const external = await (tracker === 'jira' ? jira() : linear());
    work = (
      await db
        .insertInto('works')
        .values({ workspace_id: workspace, project_id: project, key: 'APP-1', title: 'El total', origin: 'assigned', state: 'new', options: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: connection, kind: 'work', external_id: external })
      .execute();
    ref = { connectionId: connection, kind: 'work', id: external };
    anaUser = await user('ana', ana);
    await user('luis', null);
  });

  async function jira(): Promise<string> {
    const sim = new JiraSimulator();
    sim.addProject('APP');
    [ana, luis] = [sim.addUser('Ana'), sim.addUser('Luis')];
    issues = await JiraIssues.connect({
      connectionId: connection,
      client: new JiraClient(sim.transport),
      site: sim.site,
      project: 'APP',
      profile: 'personal',
    });
    const { id } = sim.createIssue('APP', { summary: 'El total' });
    world = {
      assign: (who) => sim.edit(id, { assignee: who }),
      assignee: () => sim.issues.get(id)!.assignee,
      forget: (who) => void sim.users.delete(who),
    };

    return id;
  }

  async function linear(): Promise<string> {
    const sim = new LinearSimulator();
    const team = sim.addTeam('ENG');
    const owner = sim.addUser('Dueña del token');
    sim.viewerId = owner.id;
    [ana, luis] = [sim.addUser('Ana'), sim.addUser('Luis')];
    issues = new LinearIssues({
      connectionId: connection,
      client: new LinearClient(sim.transport, sim.upload),
      profile: 'personal',
      identity: owner,
      teamId: team,
    });
    const { id } = sim.createIssue(team, { title: 'El total' });
    world = {
      assign: (who) => sim.editIssue(id, { assigneeId: who }),
      assignee: () => sim.issues.get(id)!.assigneeId,
      forget: (who) => void sim.users.delete(who),
    };

    return id;
  }

  async function user(login: string, who: { id: string; login: string } | null): Promise<string> {
    const choice = who ? JSON.stringify({ contoso: { id: who.id, name: who.login } }) : null;
    const { id } = await db
      .insertInto('users')
      .values({ name: login, login, [tracker]: choice })
      .returning('id')
      .executeTakeFirstOrThrow();

    return id;
  }

  const writes = (onePerson = false) =>
    new ModelWrites({
      db,
      repo: REPO,
      source: 'dashboard',
      onePerson,
      showsTasks: async () => true,
      integrations: { issues: async () => issues, code: async () => ({}) as CodeIntegration },
    });
  const send = () => dispatchOutbox(db, { registry: { resolve: async () => issues as never } });
  const row = async () => {
    const found = await db.selectFrom('works').select(['responsible_user_id', 'options', 'state']).where('id', '=', work).executeTakeFirstOrThrow();
    return { responsible: found.responsible_user_id, assignment: assignmentOf(found.options), state: found.state };
  };
  const blocks = () => db.selectFrom('blocks').select('reason').execute();

  it('is who delegated it, by the account they chose, never the owner of the token', async () => {
    await writes().delegate(ref, 'ana');
    await send();

    expect(world.assignee()).toBe(ana.id);
    expect(await row()).toMatchObject({ responsible: anaUser, assignment: { state: 'placed', who: { id: ana.id } }, state: 'ready' });
  });

  it("is the connection's account in an installation of one person, without choosing anything", async () => {
    await writes(true).delegate(ref, 'luis');
    await send();

    expect(world.assignee()).toBe(issues.actor.identity!.id);
  });

  it('is the account they connected, when they chose none', async () => {
    const { id } = await db.selectFrom('users').select('id').where('login', '=', 'luis').executeTakeFirstOrThrow();
    await db
      .insertInto('person_accounts')
      .values({ user_id: id, integration: tracker, account_id: luis.id, account_login: 'Luis', token_sealed: 'x' } as never)
      .execute();

    await writes().delegate(ref, 'luis');
    await send();

    expect(world.assignee()).toBe(luis.id);
  });

  it('stays unassigned, and says so, when nobody knows who they are; choosing it later assigns it', async () => {
    await writes().delegate(ref, 'luis');
    await send();
    const before = { assignee: world.assignee(), ...(await row()) };

    await db
      .updateTable('users')
      .set({ [tracker]: JSON.stringify({ contoso: { id: luis.id, name: 'Luis' } }) })
      .where('login', '=', 'luis')
      .execute();
    const assigned = await assignWaiting(db, 'luis', tracker, 'contoso');
    await send();

    expect(before).toMatchObject({ assignee: null, assignment: { state: 'unknown' }, state: 'ready' });
    expect(assigned).toBe(1);
    expect(world.assignee()).toBe(luis.id);
    expect((await row()).assignment?.state).toBe('placed');
  });

  it.each(['ana', 'luis'])('keeps the assignee the issue already had, delegated by %s', async (login) => {
    world.assign(issues.actor.identity!.id);

    await writes().delegate(ref, login);
    await send();

    expect(world.assignee()).toBe(issues.actor.identity!.id);
    expect((await row()).assignment?.state).toBe('kept');
  });

  it("goes on, unblocked, when the tracker doesn't take them", async () => {
    // Assigning is refused, whatever the tracker calls it.
    const { IntegrationError } = await import('@platform/integrations/contract/errors.js');
    issues.assign = async () => {
      throw new IntegrationError('forbidden', 'sin permiso para asignar');
    };

    await writes().delegate(ref, 'ana');
    await send();

    expect(world.assignee()).toBeNull();
    expect(await row()).toMatchObject({ assignment: { state: 'rejected', who: { id: ana.id } }, state: 'ready' });
    expect(await blocks()).toEqual([]);
  });

  it('is nobody when ronin delegates it on its own, and who approved it when someone did', async () => {
    await writes().delegate(ref, null);
    await send();
    const alone = { assignee: world.assignee(), ...(await row()) };

    await writes().delegate(ref, null, { asker: { login: 'ana' } });
    await send();

    expect(alone).toMatchObject({ assignee: null, responsible: null, assignment: null });
    expect(world.assignee()).toBe(ana.id);
  });

  it('is who approved it on GitHub, by the account they connected there', async () => {
    await db.insertInto('identity_accounts').values({ user_id: anaUser, integration: 'github', external_id: '7001', login: 'ana-en-github' }).execute();

    await writes().delegate(ref, null, { asker: { github: 'ana-en-github' } });
    await send();

    expect(world.assignee()).toBe(ana.id);
  });

  it('moves to the last one who delegated it, over the one ronin put', async () => {
    await writes().delegate(ref, 'ana');
    await send();
    await db
      .updateTable('users')
      .set({ [tracker]: JSON.stringify({ contoso: { id: luis.id, name: 'Luis' } }) })
      .where('login', '=', 'luis')
      .execute();

    await writes().delegate(ref, 'luis');
    await send();

    expect(world.assignee()).toBe(luis.id);
  });

  describe('of a spec', () => {
    it('is who asked for it; stopped, ronin takes off the assignee it put', async () => {
      await writes().specMilestone(ref, 'in_progress', { assign: true, by: 'ana' });
      await writes().specMilestone(ref, 'in_review', { assign: true });
      await send();
      const during = { assignee: world.assignee(), responsible: (await row()).responsible };

      await writes().specMilestone(ref, null, { assign: false });
      await send();

      expect(during).toEqual({ assignee: ana.id, responsible: anaUser });
      expect(world.assignee()).toBeNull();
      expect(await row()).toMatchObject({ responsible: null, assignment: null });
    });

    it.each(['before it', 'while it went on'])('stopped, keeps the assignee a person put %s', async (when) => {
      if (when === 'before it') world.assign(ana.id);
      await writes().specMilestone(ref, 'in_progress', { assign: true, by: 'ana' });
      await send();
      if (when !== 'before it') world.assign(luis.id);
      const theirs = world.assignee();

      await writes().specMilestone(ref, null, { assign: false });
      await send();

      expect(theirs).not.toBeNull();
      expect(world.assignee()).toBe(theirs);
    });

    it('stopped before anything went out, ends unassigned', async () => {
      await writes().specMilestone(ref, 'in_progress', { assign: true, by: 'ana' });
      await writes().specMilestone(ref, null, { assign: false });
      await send();

      expect(world.assignee()).toBeNull();
      expect((await row()).assignment).toBeNull();
    });

    const parts = [
      { title: 'La tabla', body: 'Lo que hace la tabla', dependsOn: [] },
      { title: 'La pantalla', body: 'Lo que hace la pantalla', dependsOn: [] },
    ];
    const assigneesOfParts = async () => {
      const refs = await db.selectFrom('external_refs').select('external_id').where('entity_type', '=', 'task').orderBy('external_id').execute();
      return Promise.all(refs.map(async (r) => (await issues.get({ ...ref, id: r.external_id })).assignee?.id ?? null));
    };

    it("has its parts' issues assigned to the same person", async () => {
      await writes().specMilestone(ref, 'in_progress', { assign: true, by: 'ana' });
      await writes().planTasks(ref, parts as never);
      await send();

      expect(await assigneesOfParts()).toEqual([ana.id, ana.id]);
    });

    it("has them made all the same when the tracker doesn't take the person, and assigned once they choose", async () => {
      world.forget(luis.id);
      await writes().specMilestone(ref, 'in_progress', { assign: true, by: 'luis' });
      await writes().planTasks(ref, parts as never);
      await send();
      const before = await assigneesOfParts();

      await db
        .updateTable('users')
        .set({ [tracker]: JSON.stringify({ contoso: { id: ana.id, name: 'Ana' } }) })
        .where('login', '=', 'luis')
        .execute();
      await assignWaiting(db, 'luis', tracker, 'contoso');
      await send();

      expect(before).toEqual([null, null]);
      expect(await assigneesOfParts()).toEqual([ana.id, ana.id]);
      expect(await blocks()).toEqual([]);
    });
  });
});
