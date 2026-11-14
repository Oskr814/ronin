// What the import and the double write share without loading the rest of
// the import (#501): the key of a GitHub issue or PR in external_refs, and
// the reasons of the blocks the import opens and resolves: ronin:blocked,
// with the reason repo_state kept (detail), and a work no person is
// responsible for (§5).
export const refKey = (repo: string, number: number) => `${repo}#${number}`;

export const BLOCK_LABELED = 'labeled';
export const BLOCK_MISSING_RESPONSIBLE = 'missing_responsible';
export const IMPORT_BLOCK_REASONS = [BLOCK_LABELED, BLOCK_MISSING_RESPONSIBLE];

// The core's, which the import leaves alone: GitHub never shows it.
export const BLOCK_QUOTA = 'quota_exhausted';

// The blocks the tracker shows (§8 step 3, reflect.ts): today, the one of
// ronin:blocked.
export const REFLECTED_BLOCK_REASONS = [BLOCK_LABELED];
