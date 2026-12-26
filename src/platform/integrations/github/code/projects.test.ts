import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listProjects } from './projects.js';
import { RecordedGithub } from './recorded.js';

// The repositories a credential reaches (#1438), against GitHub's recorded answers.

let gh: RecordedGithub;
beforeEach(() => {
  gh = new RecordedGithub();
  vi.stubGlobal('fetch', gh.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(gh.pending()).toEqual([]);
});

const repo = (full_name: string, default_branch = 'main', archived = false) => ({ full_name, default_branch, archived });

// The connection with a token of an account, or as an App.
const as = (profile: 'service_account' | 'app') => {
  const { client, actor } = gh.code();

  return { client, actor: { ...actor, profile } };
};

describe('GithubCode.listProjects', () => {
  it("gives a token's repositories page after page, without the archived ones", async () => {
    const full = Array.from({ length: 100 }, (_, i) => repo(`northwind/r${i}`));
    gh.on('GET /user/repos?sort=pushed&per_page=100&page=1', { body: full });
    gh.on('GET /user/repos?sort=pushed&per_page=100&page=2', { body: [repo('northwind/backoffice', 'develop'), repo('northwind/viejo', 'main', true)] });

    const listed = await listProjects(as('service_account'));

    expect(listed).toHaveLength(101);
    expect(listed.at(-1)).toEqual({ repo: 'northwind/backoffice', defaultBranch: 'develop' });
  });

  it("gives an App's installation its own", async () => {
    gh.on('GET /installation/repositories?per_page=100&page=1', { body: { total_count: 1, repositories: [repo('contoso/contoso')] } });

    const listed = await listProjects(as('app'));

    expect(listed).toEqual([{ repo: 'contoso/contoso', defaultBranch: 'main' }]);
  });
});
