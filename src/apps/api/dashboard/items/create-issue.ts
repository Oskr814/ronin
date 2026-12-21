import { log } from '@platform/logger.js';
import { issueResource } from '@platform/locks/locks.js';
import { install } from '@platform/config/reach.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Session } from '@domains/access/types.js';
import { repoApps } from '@domains/runtime/manifest.js';
import { otherTracker } from '@domains/model/tracker-work.js';
import { branchIdOf } from '@domains/model/stack.js';
import { delegateIssue } from './actions.js';
import { expireGithub, repoGithub, updateGithub } from './github.js';
import { repoLinear } from './linear.js';
import { createFromDashboard, createInTracker, creationKey, NewIssueError, parseNewIssue, type AfterCreate } from './new-issue.js';
import { checkRunChoice } from '@domains/workspaces/run-choices.js';
import type { RunChoice } from '@domains/model/work-run.js';
import type { Wake } from './types.js';

// What «Nuevo issue» does (#100), for its route and for the workspace's
// chat (#1083): created as whoever asks, on GitHub or in the workspace's
// tracker, and delegated, a spike or a spec asked for as the dialog says.
// The caller checks that they may (`acciones` in `entry`'s repo).

export interface CreatedIssue {
  // The dashboard's id: owner/repo#12, or <workspace>/ENG-12.
  id: string;
  url: string;
  number?: number;
  key?: string;
  after: AfterCreate;
  app?: string;
}

// `since`: a retry's (#959). In a tracker, `raw.key` already makes the
// retry find the issue it made; on GitHub, it looks for one made since then.
export async function createIssueFor(
  session: Session,
  entry: RepoEntry,
  raw: Record<string, unknown>,
  wake: Wake = async () => {},
  since?: Date,
): Promise<CreatedIssue> {
  const personal = install().takes === 'delegated';
  const run = await runToDelegate(entry.productRepo, raw);
  const tracker = await otherTracker(entry.productRepo);
  const apps = await repoApps(entry);
  if (tracker) {
    // Its planning is read only when a project or a cycle was chosen.
    const chosen = Boolean(raw.projectId || raw.cycleId);
    const planning = chosen && tracker.issues.capabilities.planning ? await tracker.issues.planning?.() : undefined;
    // And its types, only when one was chosen (#1022).
    const types = raw.type ? await tracker.issues.workTypes?.() : undefined;
    const issue = parseNewIssue(raw, apps, { planning, types, personal, tracker: true });
    const created = await createInTracker(entry, tracker, session.login, issue, creationKey(session.login, raw.key), run);
    if (issue.after !== 'none')
      await wake(entry.productRepo, [issueResource(branchIdOf(created.key))], issue.after === 'assign' ? ['assign', 'issues'] : ['issue-commands']).catch(
        (error) => log.error(`tablero: no se pudo arrancar ${created.key} enseguida; lo toma el próximo tick`, error),
      );
    // Its work is listed by the next read of the repo.
    expireGithub(entry.productRepo);

    return { ...created, after: issue.after, ...(issue.app ? { app: issue.app } : {}) };
  }

  const linear = await repoLinear(entry, await repoGithub(entry));
  const issue = parseNewIssue(raw, apps, { planning: linear?.planning, personal });
  // Delegated as from the issue's Acciones (B5c), and started now.
  const delegate = async (number: number) => {
    await delegateIssue(entry, number, session.login, undefined, run);
    await wake(entry.productRepo, [issueResource(number)], ['assign', 'issues']).catch((error) =>
      log.error(`tablero: no se pudo despertar #${number}; lo toma el próximo tick`, error),
    );
  };
  const created = await createFromDashboard(entry, session, issue, delegate, wake, since);
  // Listed right away, so it can be opened; the read that follows brings the rest.
  updateGithub(entry.productRepo, (gh) => ({
    ...gh,
    openIssues: [{ number: created.number, title: issue.title, url: created.url }, ...gh.openIssues.filter((i) => i.number !== created.number)],
  }));
  expireGithub(entry.productRepo);

  return { ...created, after: issue.after, ...(issue.app ? { app: issue.app } : {}) };
}

// The agent and level, or model, it's delegated with (#1137), as Delegar a
// ronin's: one its workspace offers. Without one, or not delegating, the workspace's.
async function runToDelegate(repo: string, raw: Record<string, unknown>): Promise<RunChoice | undefined> {
  const asked = raw.run as Record<string, unknown> | undefined;
  if (raw.after !== 'assign' || !asked || typeof asked !== 'object') return undefined;

  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  const agent = text(asked.agent);
  const level = text(asked.level);
  const model = text(asked.model);
  const checked = agent ? await checkRunChoice(repo, { agent, ...(level ? { level } : {}), ...(model ? { model } : {}) }) : null;
  if (!checked) throw new NewIssueError('Ese modelo no está disponible para este repositorio. Vuelve a elegirlo.');

  return checked;
}
