// What can be asked of ronin from an item's page (#85). Each action is a
// command that already exists on GitHub, and the dashboard writes it as
// whoever is logged in (#93): "@ronin-agent /resolve-conflicts" on the PR,
// with their GitHub token. From there it's a comment like any other — its
// webhook, the mention handler, the worker that answers it — and GitHub
// shows who asked.
//
// Some go straight to ronin instead (#446), when there's a database: they're
// kept as a command (commands/store.ts) and their worker starts without
// waiting for GitHub. Nothing is written on the issue or the PR; ronin's
// answers are on the item's page.
//
// An issue ronin doesn't manage yet can be delegated to it: its work,
// ready in the model, which the tick starts (discoverDelegatedIssues) and,
// if what's asked isn't clear, asks on the issue before touching code
// (B5c: in every mode, as personal mode did since #503). Or a /spike first,
// on one of the repo's apps, a /spec that turns it into a spec in a draft
// PR, or an /explore with the issue as its focus (#376). A work of ronin's
// is closed in the model, as done or discarded, and the tracker reflects
// it; any other open issue, on GitHub as the person, as not planned. Either
// with its reason as a comment first, where the dashboard comments.

//
// The actions live by what they do: actions/view.ts (what an action is and
// the comment it writes), actions/list.ts (what an item offers),
// actions/parts.ts (the ones several kinds share), actions/run.ts (running
// one, a comment, an issue's answers), actions/ask.ts (asked straight to
// ronin) and actions/model.ts (what they write in the model).

export { ActionError, actionComment, askReasonForRequest, MAX_TEXT, NOT_PLANNED, REASON_FOR_REQUEST } from './actions/view.js';
export type { ActionId, ActionView } from './types.js';
export { listActions, specIssueOf } from './actions/list.js';
export { recordIssueAnswers, runAction, runComment } from './actions/run.js';
export { autoMergeDirect, autoMergesSettled } from './actions/ask.js';
export { delegateIssue } from './actions/model.js';
