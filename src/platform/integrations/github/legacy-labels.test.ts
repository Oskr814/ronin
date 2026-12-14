import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GithubClient } from './client.js';
import { issuesWithLabel, labelsOf, openPullsWithLabels } from './legacy-labels.js';
import { startGithubSimulator, type RunningSimulator } from './simulator/server.js';

// The reads of ronin's labels from before the model (#970): only the
// imports of 0073 and 0075 use them, through the connection's client.

const REPO = 'northwind/shoppingcart';

let gh: RunningSimulator;
let ana: GithubClient;

beforeEach(async () => {
  gh = await startGithubSimulator();
  ana = new GithubClient({ token: gh.sim.addUser('ana').token, baseUrl: gh.url });
  gh.sim.addRepo(REPO);
});

afterEach(async () => {
  await gh.stop();
});

async function openPull(branch: string, labels: string[], assignees: string[] = []): Promise<number> {
  gh.sim.push(REPO, branch);
  const { data } = await ana.rest<{ number: number }>('POST', `/repos/${REPO}/pulls`, { title: branch, head: branch, base: 'main', body: '' });
  await ana.rest('PATCH', `/repos/${REPO}/issues/${data.number}`, { labels, assignees });

  return data.number;
}

async function openIssue(body: string, labels: string[], state: 'open' | 'closed' = 'open'): Promise<number> {
  const { data } = await ana.rest<{ number: number }>('POST', `/repos/${REPO}/issues`, { title: 'Ficha', body, labels });
  if (state === 'closed') await ana.rest('PATCH', `/repos/${REPO}/issues/${data.number}`, { state: 'closed' });

  return data.number;
}

describe('openPullsWithLabels', () => {
  it('lists every open pull request with its branch, labels, author and assignees', async () => {
    // Arrange
    const spec = await openPull('ronin/9/spec', ['ronin:ready'], ['ana']);
    const plain = await openPull('feat/otro', []);

    // Act
    const pulls = await openPullsWithLabels(ana, REPO);

    // Assert
    expect(pulls.sort((a, b) => a.number - b.number)).toEqual([
      { number: spec, headRefName: 'ronin/9/spec', labels: ['ronin:ready'], author: 'ana', assignees: ['ana'] },
      { number: plain, headRefName: 'feat/otro', labels: [], author: 'ana', assignees: [] },
    ]);
  });
});

describe('labelsOf', () => {
  it('reads the labels of one pull request', async () => {
    // Arrange
    const number = await openPull('ronin/8/spec', ['ronin:blocked']);

    // Act
    const labels = await labelsOf(ana, REPO, number);

    // Assert
    expect(labels).toEqual(['ronin:blocked']);
  });
});

describe('issuesWithLabel', () => {
  it('brings the issues with the label, open or closed, with their body, and no pull request', async () => {
    // Arrange
    const open = await openIssue('`ronin-ficha:backoffice/F-0007`', ['ronin:propuesta']);
    const closed = await openIssue('`ronin-ficha:backoffice/F-0008`', ['ronin:propuesta'], 'closed');
    await openIssue('otro', ['bug']);
    await openPull('ronin/7/slice-1', ['ronin:propuesta']);

    // Act
    const issues = await issuesWithLabel(ana, REPO, 'ronin:propuesta');

    // Assert
    expect(issues.map((i) => [i.number, i.body]).sort()).toEqual([
      [open, '`ronin-ficha:backoffice/F-0007`'],
      [closed, '`ronin-ficha:backoffice/F-0008`'],
    ]);
  });
});
