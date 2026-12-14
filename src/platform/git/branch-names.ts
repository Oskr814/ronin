import { getDb } from '../db/db.js';
import { log } from '../logger.js';

// The names ronin's branches have on the repository (#991). ronin calls a
// branch by its own name (`ronin/<id>/slice-N`, domains/model/stack.ts):
// that says whose work it is and in what order. A repository whose rules ask
// for another format (a pre-commit hook, its git conventions) gets the
// branch with the name the agent gave it (`git branch -m`), and the table
// branch_names says which is which. Whatever reads a branch from the
// repository asks roninBranchOf for ronin's name; whatever writes to the
// repository asks remoteBranchOf for the real one.
//
// Read synchronously, from what this process loaded: each withActiveRepo
// loads its repo's again when what it has is older than FRESH_MS
// (repo-context.ts), and a process that names a branch knows at once.

const FRESH_MS = 5_000;

interface Names {
  toRonin: Map<string, string>;
  toRemote: Map<string, string>;
  at: number;
}

const byRepo = new Map<string, Names>();

const RONIN_PREFIX = 'ronin/';

function namesOf(repo: string): Names {
  let names = byRepo.get(repo);
  if (!names) {
    names = { toRonin: new Map(), toRemote: new Map(), at: 0 };
    byRepo.set(repo, names);
  }

  return names;
}

// ronin's name of a branch of `repo`, as the repository calls it; the same
// name when it's already ronin's or isn't one of ronin's.
export function roninBranchName(repo: string, branch: string): string {
  if (branch.startsWith(RONIN_PREFIX)) return branch;

  return byRepo.get(repo)?.toRonin.get(branch) ?? branch;
}

// What the repository calls one of ronin's branches; the same name when the
// agent didn't rename it.
export function remoteBranchName(repo: string, roninBranch: string): string {
  return byRepo.get(repo)?.toRemote.get(roninBranch) ?? roninBranch;
}

function remember(repo: string, roninBranch: string, branch: string): void {
  const names = namesOf(repo);
  names.toRonin.set(branch, roninBranch);
  names.toRemote.set(roninBranch, branch);
}

// Loads the repo's names again if what this process has is old.
export async function refreshBranchNames(repo: string, now = Date.now()): Promise<void> {
  const names = byRepo.get(repo);
  if (names && now - names.at < FRESH_MS) return;

  try {
    // Without a database (a test that doesn't need one), getDb throws: nothing to load.
    const db = getDb();
    const rows = await db.selectFrom('branch_names').select(['ronin_branch', 'branch']).where('repo', '=', repo).execute();
    const fresh: Names = { toRonin: new Map(), toRemote: new Map(), at: now };
    for (const row of rows) {
      fresh.toRonin.set(row.branch, row.ronin_branch);
      fresh.toRemote.set(row.ronin_branch, row.branch);
    }
    byRepo.set(repo, fresh);
  } catch (error) {
    // The names it had stay, until the next try: a branch renamed meanwhile is seen then.
    namesOf(repo).at = now;
    // Without a database (NO_DATABASE, db.ts) there's nothing to say.
    if (error instanceof Error && error.message.includes('DATABASE_URL')) return;
    log.error(`ramas: no se pudieron leer los nombres de ${repo}`, error);
  }
}

// The agent gave one of ronin's branches the name the repository's rules
// ask for: kept for good, here and in the database.
export async function nameBranch(repo: string, roninBranch: string, branch: string): Promise<void> {
  await getDb()
    .insertInto('branch_names')
    .values({ repo, ronin_branch: roninBranch, branch })
    .onConflict((c) => c.columns(['repo', 'ronin_branch']).doUpdateSet({ branch }))
    .execute();
  remember(repo, roninBranch, branch);
}

// For tests: what each repo's branches are called, as if loaded.
export function setBranchNames(repo: string, pairs: Record<string, string>): void {
  const names: Names = { toRonin: new Map(), toRemote: new Map(), at: Date.now() };
  byRepo.set(repo, names);
  for (const [roninBranch, branch] of Object.entries(pairs)) remember(repo, roninBranch, branch);
}

export function clearBranchNames(): void {
  byRepo.clear();
}
