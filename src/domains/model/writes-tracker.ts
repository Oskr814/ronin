import type { Db } from '@platform/db/db.js';
import type { WorkState } from '@platform/db/schema.js';
import { withWorkReference } from '@platform/integrations/contract/change-body.js';
import type { IssuesIntegration, PlacedSpec } from '@platform/integrations/contract/issues.js';
import { log } from '@platform/logger.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { Querier } from '@domains/model/work/types.js';
import { enqueueWrite } from '@domains/model/outbox/outbox.js';
import { readProjectOf } from './projects/sync.js';
import { reflectWork, trackerRef } from './reflect.js';
import { codeConnection } from './writes-rows.js';
import { assignResponsible, clearResponsible, releaseResponsible, setResponsible } from './responsible.js';
import type { Asker, ModelWritesDeps, OpenTaskChange, WorkRef } from './types.js';

// What the model's writes ask of a work's tracker and its code (writes.ts):
// opening its change, linking it, the spec's assignment and its links, and
// the issue a comment goes to.

type Integrations = NonNullable<ModelWritesDeps['integrations']>;

type Actor = IssuesIntegration['actor'] | null;

export async function openThroughCode(
  integrations: Integrations,
  db: Db,
  repo: string,
  work: WorkRef,
  input: OpenTaskChange,
): Promise<{ number: number; url: string; author: string | null }> {
  const project = { repo };
  const issues = await integrations.issues(work.connectionId);
  const reference = await issues.changeReference({ connectionId: work.connectionId, kind: 'work', id: work.externalId }, { closes: input.closes, project });
  const code = await integrations.code(await codeConnection(db, work));
  const ref = await code.openChange({
    project,
    branch: input.branch,
    base: input.base,
    title: input.title,
    body: withWorkReference(reference, input.body),
    draft: input.draft,
  });

  return { number: Number(ref.id.slice(ref.id.lastIndexOf('#') + 1)), url: ref.url ?? '', author: code.actor?.identity?.login ?? null };
}

// Linear's attachment of an opened change (B6d).
export async function enqueueLinkChange(trx: Querier, work: WorkRef, opened: { number: number; url: string }, title: string): Promise<void> {
  await enqueueWrite(trx, {
    connectionId: work.connectionId,
    operation: 'issues.linkChange',
    payload: { ref: { connectionId: work.connectionId, kind: 'work' as const, id: work.externalId }, url: opened.url, title },
    key: `link:${work.id}:${opened.number}`,
    onBehalfOf: null,
    concerns: { type: 'work', id: work.id },
  });
}

// Which account the connection of a work's tracker writes with; null when
// it can't be told now.
export async function trackerActor(deps: Pick<ModelWritesDeps, 'integrations'>, work: WorkRef): Promise<Actor> {
  if (!deps.integrations) return null;

  try {
    return (await deps.integrations.issues(work.connectionId)).actor;
  } catch (error) {
    log.error(`modelo: no se sabe con qué cuenta escribe la conexión ${work.connectionId}`, error);
    return null;
  }
}

interface Assigning {
  actor: Actor;
  onePerson: boolean;
}

// The delegated work's assignee: ronin's own account, when it's one that
// can be (a service account's token); on a tracker whose connection is a
// person's, its responsible (responsible.ts).
export async function enqueueDelegatedAssign(trx: Querier, work: WorkRef, asker: Asker | null, user: string | null, opts: Assigning): Promise<void> {
  if (opts.actor?.profile !== 'service_account' || !opts.actor.identity) return assignResponsible(trx, work, asker, opts);

  await setResponsible(trx, work, asker);
  const ref: ExternalRef = { connectionId: work.connectionId, kind: 'work', id: work.externalId };
  await enqueueWrite(trx, {
    connectionId: work.connectionId,
    operation: 'issues.assign',
    payload: { ref, who: opts.actor.identity },
    key: `assign:${work.id}:${opts.actor.identity.id}`,
    onBehalfOf: user,
    concerns: { type: 'work', id: work.id },
  });
}

// What specMilestone() writes: the state the tracker shows and the
// assignment, in one transaction. `by`: who asked for the spec.
export async function writeSpecMilestone(
  db: Db,
  work: WorkRef,
  shown: WorkState | null,
  { assign, by }: { assign: boolean; by?: string },
  opts: Assigning,
): Promise<void> {
  const reflected = { id: work.id, connectionId: work.connectionId, externalId: work.externalId };
  const actor = opts.actor;

  await db.transaction().execute(async (trx) => {
    await reflectWork(trx, reflected, shown ?? undefined);
    if (actor?.profile !== 'service_account' || !actor.identity) {
      if (!assign) return releaseResponsible(trx, work);
      return assignResponsible(trx, work, by ? { login: by } : null, opts);
    }

    if (assign) await setResponsible(trx, work, by ? { login: by } : null);
    else await clearResponsible(trx, work);
    const ref: ExternalRef = { connectionId: work.connectionId, kind: 'work', id: work.externalId };
    const who = assign ? actor.identity : null;
    await enqueueWrite(trx, {
      connectionId: work.connectionId,
      operation: 'issues.assign',
      payload: { ref, who },
      key: `spec-assign:${work.id}:${who ? 'ronin' : 'none'}:${Date.now()}`,
      onBehalfOf: null,
      concerns: { type: 'work', id: work.id },
    });
  });
}

// A merged spec's links at the end of the issue, under "## Spec", once.
// A spec approved in ronin (#1141), for the tracker to group its work by,
// once by its key.
export interface SpecToPlace {
  spec: PlacedSpec;
  key: string;
}

export async function appendSpecLinks(issues: IssuesIntegration, ref: ExternalRef, links: string, place?: SpecToPlace): Promise<string> {
  // First its project or epic (Linear's, JIRA's), with the spec in it; then
  // the link in the issue. Linear, JIRA: the tracker that has it, where
  // the spec stays; without it, the issue's link is enough.
  if (place && issues.placeSpec) {
    const placed = await issues.placeSpec(ref, place.spec, place.key);
    if (placed) log.info(`spec ${ref.id}: el spec quedó en ${placed.url}`);
  }

  const body = (await issues.get(ref)).body.trimEnd();
  if (body.includes(links.trim())) return body;

  const next = `${body ? `${body}\n\n` : ''}## Spec\n\n${links.trim()}\n`;
  await issues.updateBody(ref, next);
  return next;
}

// The links, and the project the tracker put the work in with its spec
// (#1293), kept in the model right away. The tick asks for it again: if it
// can't be read now, the spec goes on.
export async function placeSpecLinks(
  deps: { db: Db; repo: string },
  issues: IssuesIntegration,
  work: WorkRef,
  links: string,
  place?: SpecToPlace,
): Promise<string> {
  const body = await appendSpecLinks(issues, { connectionId: work.connectionId, kind: 'work', id: work.externalId }, links, place);
  if (place && issues.projects)
    await readProjectOf(deps.db, issues.projects, deps.repo, { workId: work.id, connectionId: work.connectionId, externalId: work.externalId }).catch(
      (error: unknown) => log.error(`spec ${work.externalId}: no se pudo leer en qué proyecto quedó`, error),
    );

  return body;
}

// Its issue on the workspace's tracker (#713): the GitHub issue of a
// workspace on Linear isn't the tracker's. Without one there, the one
// it was asked for.
export async function onTracker(integrations: Integrations, db: Db, found: WorkRef): Promise<{ work: WorkRef; issues: IssuesIntegration }> {
  const tracker = await trackerRef(db, { id: found.id, connectionId: found.connectionId, externalId: found.externalId });
  const work = tracker ? { ...found, connectionId: tracker.connectionId, externalId: tracker.externalId } : found;

  return { work, issues: await integrations.issues(work.connectionId) };
}

// Loaded only when used: the registry reads the whole configuration.
export async function registry() {
  return (await import('@platform/integrations/registry/registry.js')).connectionRegistry();
}

// Whether a connection's tracker shows tasks, once per connection and process.
const shown = new Map<string, Promise<boolean>>();

export function showsTasks(connectionId: string): Promise<boolean> {
  let known = shown.get(connectionId);
  if (!known) {
    known = registry()
      .then((r) => r.resolve(connectionId, 'issues'))
      .then((issues) => issues.capabilities.tasks !== 'none' || issues.capabilities.subWorks);
    // A connection that can't be built now is asked again next time.
    known.catch(() => shown.delete(connectionId));
    shown.set(connectionId, known);
  }

  return known;
}
