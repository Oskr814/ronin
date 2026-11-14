import type { RepoEntry } from '@platform/agents/repo-context.js';

// Whether a project has the import to ronin's own model on (#501):
// `"model": { "import": true }` in its entry of repos.json. Apart from the
// import itself, so the scheduler asks without loading it.
export const importOn = (entry: RepoEntry) => entry.model?.import === true;

// Whether the tick writes the model as it goes (#501, §8 step 2, the double
// write): `"model": { "write": true }`. It still writes the labels and the
// checklist as before; the import keeps comparing.
export const writeOn = (entry: RepoEntry) => entry.model?.write === true;

// Whether the planner decides next to the tick, without acting, and
// compares (#501, §8 step 2, its second half): `"model": { "decide": "shadow" }`.
export const shadowOn = (entry: RepoEntry) => writeOn(entry) && entry.model?.decide === 'shadow';

// Whether the planner decides and acts (#501, §8 step 2): `"model": { "decide": true }`.
// The tick's own issue path stays out of the repo.
export const decideOn = (entry: RepoEntry) => writeOn(entry) && entry.model?.decide === true;

// Whether the state labels and ronin:blocked go out from the model, by the
// outbox, as its reflection (#501, §8 step 3): `"model": { "reflect": true }`.
export const reflectOn = (entry: RepoEntry) => decideOn(entry) && entry.model?.reflect === true;
