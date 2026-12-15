import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { refKey } from '@domains/model/keys.js';
import { ActionError } from './view.js';

// The branches Delegar a ronin offers to start from (#1040): the repo's
// main one first, then the rest, the latest commit first, each with its
// open pull request and the work that pull request is of, by the key
// people call it (APP-123, #12).

export interface BranchView {
  name: string;
  committedAt: string | null;
  change: { number: number; title: string; key: string | null } | null;
}

const LIMIT = 300;

export const rootBranchOf = (entry: Pick<RepoEntry, 'worktreeBaseRef'>) => (entry.worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');

export async function repoBranches(entry: RepoEntry): Promise<{ root: string; branches: BranchView[] }> {
  const repo = await codeOf(entry.productRepo);
  if (!repo.code.listBranches) throw new ActionError('Este repositorio no deja elegir otra rama base.');

  const root = rootBranchOf(entry);
  const listed = await repo.code.listBranches(repo.project, { first: LIMIT });
  const keys = await workKeys(
    entry.productRepo,
    listed.flatMap((b) => (b.change ? [b.change.number] : [])),
  );
  const view = (b: (typeof listed)[number]): BranchView => ({
    name: b.name,
    committedAt: b.committedAt?.toISOString() ?? null,
    change: b.change ? { ...b.change, key: keys.get(b.change.number) ?? null } : null,
  });
  const main = listed.find((b) => b.name === root);

  return {
    root,
    branches: [main ? view(main) : { name: root, committedAt: null, change: null }, ...listed.filter((b) => b.name !== root).map(view)],
  };
}

// The base asked for, as the work keeps it: none for the main branch, and
// only one the repository has.
export async function checkBase(entry: RepoEntry, base: string | undefined): Promise<string | undefined> {
  const name = base?.trim();
  if (!name || name === rootBranchOf(entry)) return undefined;

  const repo = await codeOf(entry.productRepo);
  if (!repo.code.listBranches) throw new ActionError('Este repositorio no deja elegir otra rama base.');
  const found = await repo.code.listBranches(repo.project, { query: name, first: LIMIT });
  if (!found.some((b) => b.name === name)) throw new ActionError(`No hay ninguna rama ${name} en ${entry.productRepo}.`);

  return name;
}

// The key of the work each pull request is of, among ronin's.
async function workKeys(repo: string, numbers: number[]): Promise<Map<number, string>> {
  if (numbers.length === 0) return new Map();

  const rows = await getDb()
    .selectFrom('external_refs as c')
    .innerJoin('changes', 'changes.id', 'c.entity_id')
    .innerJoin('works', 'works.id', 'changes.work_id')
    .select(['c.external_id', 'works.key'])
    .where('c.entity_type', '=', 'change')
    .where('c.kind', '=', 'change')
    .where(
      'c.external_id',
      'in',
      numbers.map((n) => refKey(repo, n)),
    )
    .execute();
  const keys = new Map<number, string>();
  for (const row of rows) {
    if (!row.key) continue;
    const number = Number(row.external_id.slice(row.external_id.lastIndexOf('#') + 1));
    keys.set(number, row.key.startsWith(`${repo}#`) ? row.key.slice(repo.length) : row.key);
  }

  return keys;
}
