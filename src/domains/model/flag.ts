import type { RepoEntry } from '@platform/agents/repo-context.js';
import { roninMode } from '@platform/config/personal.js';

// The steps of ronin's own model a repo has on (#501, docs/INTEGRATIONS.md
// §8). Since plan B's step B2a the planner is the only path of an issue's
// job: with a database, every repo imports to the model, writes it as it
// goes and decides with the planner. What's left as a choice is whether
// the labels are only the model's reflection.
//
// In personal mode (#503) everything is on: ronin works as the dev, so it
// can't tell its own labels and assignments from the dev's, and only the
// model says what ronin is doing.
const personal = () => roninMode() === 'personal';

// Every repo is imported to the model: the planner decides from it. The
// entry stays as the argument for what asks per repo.
export const importOn = (_entry: RepoEntry) => true;

// Whether the state labels and ronin:blocked go out from the model, by the
// outbox, as its reflection (#501, §8 step 3): `"model": { "reflect": true }`.
export const reflectOn = (entry: RepoEntry) => personal() || entry.model?.reflect === true;
