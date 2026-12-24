import type { ExternalRef, IdempotencyKey } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { NewProject, PlacedSpec } from '../contract/issues.js';
import { markerOf, withMarker } from '../github/shared.js';
import type { LinearClient } from './client.js';
import { Q, type LinearPlanningNodes } from './queries.js';

// A team's projects as ronin makes them (a meeting's proposals, #501 B7f;
// a spec approved in ronin, #1141), and the spec's place in one.

// Linear's limit on a project's one-line summary.
const PROJECT_SUMMARY_MAX = 255;

export interface LinearProjectDeps {
  client: LinearClient;
  teamId: string;
  planning(): Promise<LinearPlanningNodes>;
  projectOf(ref: ExternalRef): Promise<ExternalRef | null>;
}

const DOCUMENTS = 'query RoninDocuments($id: String!) { project(id: $id) { documents(first: 50) { nodes { id title } } } }';
const DOCUMENT_CREATE = 'mutation RoninDocumentCreate($input: DocumentCreateInput!) { documentCreate(input: $input) { success document { id url } } }';

// In the team, in the workspace's first backlog status, with the key's
// marker on its page: one already made with it is the one returned.
export async function createLinearProject(deps: LinearProjectDeps, project: NewProject, key: IdempotencyKey): Promise<{ id: string; url: string }> {
  const made = await madeProject(deps, key);
  if (made) return made;

  const backlog = await firstStatus(deps.client, 'backlog');
  const summary = project.description.replace(/\s+/g, ' ').trim();
  const data = await deps.client.request<{ projectCreate: { success: boolean; project: { id: string; url: string } | null } }>(
    'RoninProjectCreate',
    Q.project,
    {
      input: {
        name: project.name,
        description: summary.length > PROJECT_SUMMARY_MAX ? `${summary.slice(0, PROJECT_SUMMARY_MAX - 1)}…` : summary,
        content: withMarker(project.content, markerOf(key)),
        teamIds: [deps.teamId],
        ...(backlog ? { statusId: backlog.id } : {}),
        ...(project.leadId ? { leadId: project.leadId } : {}),
      },
    },
  );
  if (!data.projectCreate.success || !data.projectCreate.project) throw new IntegrationError('invalid', 'Linear no creó el proyecto');

  return data.projectCreate.project;
}

// In the workspace's first completed status (#1352).
export async function completeLinearProject(client: LinearClient, id: string): Promise<void> {
  const completed = await firstStatus(client, 'completed');
  if (!completed) throw new IntegrationError('unsupported', 'Linear: el workspace no tiene un estado de proyecto completado');

  const data = await client.request<{ projectUpdate: { success: boolean } }>('RoninProjectUpdate', Q.projectUpdate, { id, input: { statusId: completed.id } });
  if (!data.projectUpdate.success) throw new IntegrationError('invalid', 'Linear no completó el proyecto');
}

// The workspace's first project status of a type.
async function firstStatus(client: LinearClient, type: string): Promise<{ id: string } | undefined> {
  const { projectStatuses } = await client.request<{ projectStatuses: { nodes: Array<{ id: string; type: string; position: number }> } }>(
    'RoninProjectStatuses',
    Q.statuses,
  );

  return projectStatuses.nodes.filter((s) => s.type === type).sort((a, b) => a.position - b.position)[0];
}

// The spec's project, made once by its key, with each of its files as a
// document, and the work's issue in it: its sub-issues, the spec's parts,
// go in its project too (sub-works.ts). An issue already in a project of
// the team's stays there, and nothing is made.
export async function placeLinearSpec(deps: LinearProjectDeps, ref: ExternalRef, spec: PlacedSpec, key: IdempotencyKey): Promise<{ url: string } | null> {
  const made = await madeProject(deps, key);
  const current = await deps.projectOf(ref);
  if (current && current.id !== made?.id) return null;

  const content = [`[El spec, aprobado en ronin](${spec.link})`, spec.summary].filter(Boolean).join('\n\n');
  const project = made ?? (await createLinearProject(deps, { name: spec.title, description: spec.summary, content }, key));
  const { project: found } = await deps.client.request<{ project: { documents: { nodes: Array<{ title: string }> } } | null }>('RoninDocuments', DOCUMENTS, {
    id: project.id,
  });
  const titles = new Set((found?.documents.nodes ?? []).map((d) => d.title));
  for (const file of spec.files) {
    const title = documentTitle(file.path);
    if (titles.has(title)) continue;
    await deps.client.request('RoninDocumentCreate', DOCUMENT_CREATE, { input: { projectId: project.id, title, content: file.content } });
  }
  if (!current) await deps.client.request('RoninUpdate', Q.update, { id: ref.id, input: { projectId: project.id } });

  return { url: project.url };
}

async function madeProject(deps: LinearProjectDeps, key: IdempotencyKey): Promise<{ id: string; url: string } | undefined> {
  const marker = markerOf(key);
  const made = (await deps.planning()).projects.nodes.find((p) => (p.content ?? '').includes(marker));

  return made ? { id: made.id, url: made.url } : undefined;
}

// What a spec's file is called among the project's documents.
export function documentTitle(path: string): string {
  if (path === 'spec.md') return 'Spec';
  if (path === 'design.md') return 'Diseño';

  return path;
}
