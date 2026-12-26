// What the dashboard reads of the repos a session sees (#65): the sidebar
// and the status bar (snapshot), Hoy, and each item with what GitHub has on
// it. Every read takes the session's access (#106, access/access.ts), so it never
// reaches a repo the person can't see on GitHub. apps/api/dashboard/items/routes.ts answers
// with it.
//
// By what it reads: service/snapshot.ts (the sidebar, the status bar and
// Hoy), service/context.ts (an item by its id, with what GitHub and ronin
// have on it), service/detail.ts (its page) and service/exploration.ts (an
// exploration PR's findings).

export { forgetReadiness, snapshot, todayWithCycles, visibleQuotas, warmDashboard } from './service/snapshot.js';
export { filesContext, issueOfItem, itemContext, itemRef, prOfItem, warmFiles, workRef } from './service/context.js';
export { actionsOf, detail, mustOffer, offeredTo, type Viewer } from './service/detail.js';
export { lookAt } from './service/look.js';
export { exploration, explorationContext, explorationPedidos } from './service/exploration.js';
