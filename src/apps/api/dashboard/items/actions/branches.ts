import { sql } from 'kysely';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { ProjectBranch } from '@platform/integrations/contract/code.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { refKey } from '@domains/model/keys.js';
import { ActionError } from './view.js';

// The branches Delegar a ronin offers to start from (#1040): the repo's main
// one, without asking its code integration, and the rest only by searching.
// A repository may have thousands, and reading them all took as many seconds
// as pages. Each comes with its open pull request and the work that pull
// request is of, by the key people call it (APP-123, #12).

export interface BranchView {
  name: string;
  committedAt: string | null;
  change: { number: number; title: string; key: string | null } | null;
}

// How many a search gives by their name, and as many by their pull request.
const LIMIT = 50;

export const rootBranchOf = (entry: Pick<RepoEntry, 'worktreeBaseRef'>) => (entry.worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');

export async function repoBranches(entry: RepoEntry, query = ''): Promise<{ root: string; branches: BranchView[] }> {
  const repo = await codeOf(entry.productRepo);
  if (!repo.code.listBranches) throw new ActionError('Este repositorio no deja elegir otra rama base.');

  const root = rootBranchOf(entry);
  const asked = query.trim();
  if (!asked) return { root, branches: [{ name: root, committedAt: null, change: null }] };

  const [named, ofChanges] = await Promise.all([
    repo.code.listBranches(repo.project, { query: asked, first: LIMIT, quick: true }),
    branchesOfChanges(entry.productRepo, asked),
  ]);
  const names = new Set(named.map((b) => b.name));
  const listed = [...named, ...ofChanges.filter((b) => !names.has(b.name))];
  const keys = await workKeys(
    entry.productRepo,
    listed.flatMap((b) => (b.change ? [b.change.number] : [])),
  );
  const view = (b: (typeof listed)[number]): BranchView => ({
    name: b.name,
    committedAt: b.committedAt?.toISOString() ?? null,
    change: b.change ? { ...b.change, key: keys.get(b.change.number) ?? null } : null,
  });

  return { root, branches: listed.map(view) };
}

// Those whose open pull request has what's searched in its title, its number
// or its work's key, as the base has them: the repository's last read (0113)
// and the model's own.
async function branchesOfChanges(repo: string, asked: string): Promise<ProjectBranch[]> {
  const like = `%${asked.replace(/[\\%_]/g, '\\$&')}%`;
  const digits = /^[#!]?(\d+)$/.exec(asked)?.[1];
  const db = getDb();
  const [read, ofWorks] = await Promise.all([
    db
      .selectFrom('repo_changes')
      .select(['number', 'title', sql<string>`shown->>'headRefName'`.as('branch')])
      .where('repo', '=', repo)
      .where('state', '=', 'open')
      .where(sql<string>`shown->>'headRefName'`, 'is not', null)
      // A fork's branch isn't the repository's.
      .where(sql<string>`shown->>'fork'`, 'is', null)
      .where((eb) => eb.or([eb('title', 'ilike', like), ...(digits ? [eb(sql<string>`number::text`, 'like', `${digits}%`)] : [])]))
      .orderBy('number', 'desc')
      .limit(LIMIT)
      .execute(),
    db
      .selectFrom('changes')
      .innerJoin('works', 'works.id', 'changes.work_id')
      .innerJoin('projects', 'projects.id', 'changes.project_id')
      .innerJoin('external_refs as c', (join) => join.onRef('c.entity_id', '=', 'changes.id').on('c.entity_type', '=', 'change').on('c.kind', '=', 'change'))
      .select(['c.external_id', 'changes.title', 'changes.branch'])
      .where('projects.repo', '=', repo)
      .where('changes.state', '=', 'open')
      // An issue of the repository's own is called #12, without the repository.
      .where(sql<string>`replace(works.key, ${`${repo}#`}, '#')`, 'ilike', like)
      .orderBy('changes.id', 'desc')
      .limit(LIMIT)
      .execute(),
  ]);
  const found = new Map<string, ProjectBranch>();
  for (const c of [...ofWorks.map((w) => ({ number: numberOf(w.external_id), title: w.title ?? '', branch: w.branch })), ...read])
    found.set(c.branch, { name: c.branch, committedAt: null, change: { number: c.number, title: c.title } });

  return [...found.values()];
}

const numberOf = (externalId: string) => Number(externalId.slice(externalId.lastIndexOf('#') + 1));

// The base asked for, as the work keeps it: none for the main branch, and
// only one the repository has.
export async function checkBase(entry: RepoEntry, base: string | undefined): Promise<string | undefined> {
  const name = base?.trim();
  if (!name || name === rootBranchOf(entry)) return undefined;

  const repo = await codeOf(entry.productRepo);
  if (!repo.code.listBranches) throw new ActionError('Este repositorio no deja elegir otra rama base.');
  const found = await repo.code.listBranches(repo.project, { query: name, first: LIMIT, quick: true });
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
    keys.set(numberOf(row.external_id), row.key.startsWith(`${repo}#`) ? row.key.slice(repo.length) : row.key);
  }

  return keys;
}
