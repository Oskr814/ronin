import { Hono } from 'hono';
import { programsRoutes } from '@domains/workspaces/programs.js';
import { settingsRoutes } from '@domains/workspaces/routes.js';
import { assignWaiting } from '@domains/model/responsible.js';
import { jiraProjects, linearTeams } from '@domains/workspaces/tracker-people.js';
import { workspaceRef, workspaceRefs } from '@domains/workspaces/manage.js';
import { accessRoutes } from '@domains/access/routes.js';
import { autonomyRoutes } from '@domains/develop/autonomy/routes.js';
import { deployRoutes } from '@domains/deploys/routes.js';
import { explorationRoutes } from '@apps/api/dashboard/explorations.js';
import { boardRoutes, itemsRoutes } from '@apps/api/dashboard/items/routes.js';
import { meetingsRoutes } from '@domains/meetings/routes.js';
import { metricsRoutes } from '@domains/metrics/routes.js';
import { runnersRoutes } from '@domains/runners/routes.js';
import { requestsRoutes, portalAdminRoutes } from '@apps/api/dashboard/portal.js';
import { mdImageRoutes } from '@apps/api/dashboard/md-images.js';
import { evidenceRoutes, runsRoutes } from '@apps/api/dashboard/runs.js';
import { eventsRoutes } from './dashboard/events.js';
import { liveRoutes } from '@apps/api/dashboard/live-edit.js';
import { chatRoutes } from '@apps/api/dashboard/chat/routes.js';
import { specRoutes } from '@apps/api/dashboard/spec.js';
import { specLiveRoutes } from '@apps/api/dashboard/spec-live.js';
import { versionRoutes } from '@apps/api/dashboard/version.js';
import { reportRoutes } from '@apps/api/dashboard/report.js';
import { followsRoutes } from '@apps/api/dashboard/follows/routes.js';
import { importsRoutes } from '@apps/api/dashboard/imports/routes.js';
import { projectsRoutes } from '@apps/api/dashboard/projects/routes.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { getDb } from '@platform/db/db.js';
import { enqueueEvent } from './jobs/store.js';
import { programInstalled } from './programs.js';

// What's asked from the tablero starts its issue's or PR's run now (#446):
// a job like a webhook's (webhooks/github.ts), joined to one already
// waiting for the same ones.
export async function wake(repo: string, resources: string[], flows: string[] = ['issues']): Promise<void> {
  const db = getDb();
  const payload = { repo, scope: { flows, resources }, receivedAt: Date.now() };
  await enqueueEvent(db, { repo, payload, dedupeKey: `event:${JSON.stringify([repo, [...resources].sort()])}` });
}

// The dashboard's API in Hono (#235, stage 6): handleDashboard (api/
// apps/api/http/dashboard.ts) hands it every /api path once tailnet.ts checked the session
// and its access. Each group of routes lives with its domain.
export const dashboardApp = new Hono<DashboardEnv>()
  .notFound((c) => c.json({ error: 'no existe' }, 404))
  .route('/api/requests', requestsRoutes({ wake }))
  .route('/api/portal-admin', portalAdminRoutes())
  .route('/api/meetings', meetingsRoutes())
  .route('/api/deploys', deployRoutes())
  .route('/api/metrics', metricsRoutes())
  .route('/api/explorations', explorationRoutes())
  .route('/api/settings', runnersRoutes())
  .route('/api/settings', settingsRoutes())
  .route('/api/settings', autonomyRoutes())
  .route(
    '/api/settings',
    accessRoutes({
      workspaceRefs,
      workspaceRef,
      trackerPeople: { linear: linearTeams, jira: jiraProjects },
      assignWaiting: (login, tracker, workspace) => assignWaiting(getDb(), login, tracker, workspace),
    }),
  )
  .route('/api/programs', programsRoutes({ installed: programInstalled }))
  .route('/api/runs', runsRoutes())
  .route('/api/events', eventsRoutes())
  .route('/api/evidence', evidenceRoutes())
  .route('/api/md-images', mdImageRoutes())
  .route('/api/live', liveRoutes())
  .route('/api/chat', chatRoutes({ wake }))
  .route('/api/spec', specRoutes())
  .route('/api/spec', specLiveRoutes())
  .route('/api/version', versionRoutes())
  .route('/api/report', reportRoutes())
  .route('/api/follows', followsRoutes())
  .route('/api/projects', projectsRoutes({ wake }))
  .route('/api/imports', importsRoutes())
  .route('/api/items', itemsRoutes({ wake }))
  .route('/api', boardRoutes({ wake }));

export type DashboardApi = typeof dashboardApp;
