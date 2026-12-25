import { describe, expect, it } from 'vitest';
import { JiraClient, type JiraReply } from './client.js';
import { JiraIssues } from './issues.js';
import { JiraSimulator } from './simulator.js';

// JIRA's epics (#954), against a JIRA that answers the few requests they
// make: an epic with its children by JQL's `parent`, found by its key, its
// link or its name among the epic types, and the epic an issue is in.

const SITE = 'https://northwind.atlassian.net';
const done = { id: '3', name: 'Finalizada', statusCategory: { key: 'done' } };
const doing = { id: '2', name: 'En curso', statusCategory: { key: 'indeterminate' } };
const canceled = { id: '4', name: 'Cancelada', statusCategory: { key: 'done' } };

const issue = (id: string, key: string, summary: string, status = doing, extra: Record<string, unknown> = {}) => ({
  id,
  key,
  fields: { summary, description: null, status, assignee: null, labels: [], updated: '2026-12-01T10:00:00.000+0000', project: { key: 'SAN' }, ...extra },
});
const EPIC = issue('100', 'SAN-20', 'Checkout en un paso', doing, { issuetype: { id: '10000', hierarchyLevel: 1 } });
const KIDS = [
  issue('101', 'SAN-21', 'Guardar la dirección', done, {
    issuetype: { id: '10001', hierarchyLevel: 0 },
    parent: { id: '100', key: 'SAN-20', fields: { issuetype: { hierarchyLevel: 1 } } },
  }),
  issue('102', 'SAN-22', 'Validar el stock', doing, { issuetype: { id: '10001', hierarchyLevel: 0 } }),
  issue('103', 'SAN-23', 'Correo de confirmación', canceled, { issuetype: { id: '10001', hierarchyLevel: 0 } }),
];
const ISSUES = [EPIC, ...KIDS];

function setup({ paged = false } = {}) {
  const asked: string[] = [];
  const reply = (body: unknown, status = 200): JiraReply => ({ status, headers: { get: () => null }, body });
  const transport = async (method: string, path: string): Promise<JiraReply> => {
    asked.push(`${method} ${path}`);
    const url = new URL(path, SITE);
    const one = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(url.pathname);
    if (one) {
      const found = ISSUES.find((n) => n.id === decodeURIComponent(one[1]!) || n.key === decodeURIComponent(one[1]!));
      return found ? reply(found) : reply({ errorMessages: ['No existe'] }, 404);
    }
    if (url.pathname.endsWith('/issuetypes'))
      return reply({
        issueTypes: [
          { id: '10000', hierarchyLevel: 1 },
          { id: '10001', hierarchyLevel: 0 },
        ],
      });
    if (url.pathname === '/rest/api/3/search/jql') {
      const jql = url.searchParams.get('jql') ?? '';
      // By pages, when the import reads them whole.
      if (jql.startsWith('parent = "SAN-20"') && url.searchParams.get('nextPageToken')) return reply({ issues: KIDS.slice(2), isLast: true });
      if (jql.startsWith('parent = "SAN-20"') && paged) return reply({ issues: KIDS.slice(0, 2), isLast: false, nextPageToken: 'dos' });
      if (jql.startsWith('parent = "SAN-20"')) return reply({ issues: KIDS, isLast: true });
      if (jql.includes('issuetype in (10000)') && jql.includes('summary ~ "checkout"')) return reply({ issues: [EPIC], isLast: true });
      return reply({ issues: [], isLast: true });
    }

    return reply({ errorMessages: [`sin respuesta para ${path}`] }, 400);
  };
  const issues = new JiraIssues({
    connectionId: 'conn-jira',
    client: new JiraClient(transport),
    site: SITE,
    project: 'SAN',
    profile: 'personal',
    identity: null,
  });

  return { issues, asked };
}

describe('JIRA epics', () => {
  it('reads an epic with its children: done counts, a canceled status does not', async () => {
    // Arrange
    const { issues } = setup();

    // Act
    const epic = await issues.projects.get({ connectionId: 'conn-jira', kind: 'project', id: '100' });

    // Assert
    expect(epic).toMatchObject({ kind: 'epic', key: 'SAN-20', title: 'Checkout en un paso', stateName: 'En curso', open: true, url: `${SITE}/browse/SAN-20` });
    expect(epic.children.map((c) => [c.key, c.done, c.open])).toEqual([
      ['SAN-21', true, false],
      ['SAN-22', false, true],
      ['SAN-23', false, false],
    ]);
  });

  it('gives all of its issues to import, page after page', async () => {
    // Arrange
    const { issues } = setup({ paged: true });

    // Act
    const works = await issues.projects.works({ connectionId: 'conn-jira', kind: 'project', id: '100' });

    // Assert
    expect(works.map((w) => [w.key, w.status])).toEqual([
      ['SAN-21', 'closed'],
      ['SAN-22', 'open'],
      ['SAN-23', 'closed'],
    ]);
  });

  it('finds it by its key, its link or its name; a standard issue is not an epic', async () => {
    // Arrange
    const { issues } = setup();

    // Act
    const byKey = await issues.projects.search('san-20');
    const byLink = await issues.projects.search(`${SITE}/browse/SAN-20`);
    const byName = await issues.projects.search('checkout');
    const notEpic = await issues.projects.search('SAN-22');

    // Assert
    expect([byKey, byLink, byName].map((found) => found.map((p) => p.key))).toEqual([['SAN-20'], ['SAN-20'], ['SAN-20']]);
    expect(notEpic).toEqual([]);
  });

  it('tells the epic an issue is in, and none for one without a parent', async () => {
    // Arrange
    const { issues } = setup();

    // Act
    const of = await issues.projects.of({ connectionId: 'conn-jira', kind: 'work', id: '101' });
    const none = await issues.projects.of({ connectionId: 'conn-jira', kind: 'work', id: '102' });

    // Assert
    expect(of).toEqual({ connectionId: 'conn-jira', kind: 'project', id: '100', url: `${SITE}/browse/SAN-20` });
    expect(none).toBeNull();
  });

  it('says who has each one, whether it began and which others block it', async () => {
    // Arrange
    const sim = new JiraSimulator();
    sim.addProject('SAN');
    const issues = new JiraIssues({
      connectionId: 'conn-jira',
      client: new JiraClient(sim.transport),
      site: SITE,
      project: 'SAN',
      profile: 'personal',
      identity: null,
    });
    const epic = sim.createIssue('SAN', { summary: 'Pagos' });
    epic.type = '1';
    const [first, second] = ['Guardar los pagos', 'Listar los pagos'].map((summary) =>
      Object.assign(sim.createIssue('SAN', { summary }), { parent: epic.key }),
    );
    sim.edit(first!.id, { assignee: sim.addUser('ana').id });
    second!.blockedBy = [first!.key];
    const ref = { connectionId: 'conn-jira', kind: 'project' as const, id: epic.id };

    // Act
    const { children } = await issues.projects.get(ref);
    const blockers = await issues.projects.blockers(ref);

    // Assert
    expect(children.map((c) => [c.key, c.assignee, c.started])).toEqual([
      [first!.key, 'ana', false],
      [second!.key, null, false],
    ]);
    expect(blockers).toEqual([{ work: second!.id, needs: first!.id }]);
  });
});
