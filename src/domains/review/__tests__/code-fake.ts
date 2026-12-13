import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { ProjectRef } from '@platform/integrations/contract/code.js';
import { FakeCode, type FakeCodeOptions } from '@platform/integrations/fakes/code.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';

// The active repo's code integration in the review's tests (#970): the fake
// code host, as codeOf gives it, and the PRs on it.

export const PROJECT: ProjectRef = { repo: 'northwind/shoppingcart' };
export const PERSON: IdentityRef = { id: '7', login: 'ana-dev' };

export function fakeRepo(opts: FakeCodeOptions = {}): RepoCode & { code: FakeCode } {
  const code = new FakeCode(opts);
  code.world.push(PROJECT, 'main', { 'src/a.ts': 'const a = 1;\n' });

  return { connectionId: code.connectionId, integration: 'github', site: '', code, project: PROJECT, change: (n) => code.changeRef(PROJECT, n) };
}

export interface FakePr {
  ref: ExternalRef;
  number: number;
  head: string;
}

// A PR of `branch` into main that changes src/a.ts, opened by a person
// unless `author` says otherwise.
export async function openPr(
  repo: RepoCode & { code: FakeCode },
  branch: string,
  opts: { author?: IdentityRef | null; fork?: boolean; draft?: boolean } = {},
): Promise<FakePr> {
  const head = repo.code.world.push(PROJECT, branch, { 'src/a.ts': `const a = '${branch}';\n` }, { from: 'main' });
  const ref = await repo.code.openChange({ project: PROJECT, branch, base: 'main', title: branch, body: '', draft: opts.draft ?? false });
  repo.code.changes.get(ref.id)!.author = opts.author === undefined ? PERSON : opts.author;
  if (opts.fork) repo.code.world.setFromFork(ref);

  return { ref, number: (await repo.code.getChange(ref)).number, head };
}

// A thread on src/a.ts: ronin's (a review of its own, as the connection) or a person's.
export async function threadOn(repo: RepoCode & { code: FakeCode }, pr: FakePr, body: string, by: IdentityRef | null = null): Promise<ExternalRef> {
  if (by) repo.code.world.comment(pr.ref, body, by, { path: 'src/a.ts', line: 1 });
  else await repo.code.review(pr.ref, { verdict: 'comment', body: '', comments: [{ path: 'src/a.ts', lines: { side: 'head', line: 1 }, body }] }, null);
  const { threads } = await repo.code.discussion(pr.ref);

  return threads.at(-1)!.ref;
}
