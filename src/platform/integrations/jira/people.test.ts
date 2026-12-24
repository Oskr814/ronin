import { expect, it } from 'vitest';
import { JiraClient, type JiraTransport } from './client.js';
import { assignablePeople } from './people.js';

it('reads every page of who the project can assign, without the applications nor who left', async () => {
  const pages: Record<string, unknown[]> = {
    // JIRA filters a page after cutting it: a short one isn't the last.
    '0': [
      { accountId: 'a2', displayName: 'Luis', active: true, accountType: 'atlassian' },
      { accountId: 'app', displayName: 'Un bot', active: true, accountType: 'app' },
    ],
    '100': [
      { accountId: 'a1', displayName: 'Ana', active: true, accountType: 'atlassian' },
      { accountId: 'a3', displayName: 'Quien se fue', active: false, accountType: 'atlassian' },
    ],
  };
  const transport: JiraTransport = async (_method, path) => {
    const query = new URL(path, 'https://northwind.atlassian.net').searchParams;
    return { status: 200, headers: { get: () => null }, body: query.get('project') === 'APP' ? (pages[query.get('startAt')!] ?? []) : [] };
  };

  const people = await assignablePeople(new JiraClient(transport), 'APP');

  expect(people).toEqual([
    { id: 'a1', name: 'Ana' },
    { id: 'a2', name: 'Luis' },
  ]);
});
