import type { RepoEntry } from '@platform/agents/repo-context.js';

// Whether a project has the import to ronin's own model on (#501):
// `"model": { "import": true }` in its entry of repos.json. Apart from the
// import itself, so the scheduler asks without loading it.
export const importOn = (entry: RepoEntry) => entry.model?.import === true;

// Whether the tick writes the model as it goes (#501, §8 step 2, the double
// write): `"model": { "write": true }`. It still writes the labels and the
// checklist as before; the import keeps comparing.
export const writeOn = (entry: RepoEntry) => entry.model?.write === true;
