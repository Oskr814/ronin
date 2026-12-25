import { randomUUID } from 'node:crypto';

// A project's documents in the Linear simulator (simulator.ts, #1141): the
// spec's files, as documentCreate leaves them and a project's documents
// read them, as a status and a body. null: an operation of another kind.

export interface SimProject {
  id: string;
  teamId: string;
  name: string;
  description: string;
  content: string;
  statusId: string | null;
  leadId: string | null;
}

export interface SimDocument {
  id: string;
  title: string;
  content: string;
}

interface WithDocuments {
  readonly projects: Map<string, unknown>;
  readonly documents: Map<string, SimDocument[]>;
}

export function documentOp(sim: WithDocuments, operation: string, vars: Record<string, unknown>): [number, unknown] | null {
  switch (operation) {
    case 'RoninDocuments': {
      const id = vars.id as string;
      if (!sim.projects.has(id)) return [200, { data: { project: null } }];

      return [200, { data: { project: { documents: { nodes: sim.documents.get(id) ?? [] } } } }];
    }
    case 'RoninDocumentCreate': {
      const input = vars.input as { projectId: string; title: string; content: string };
      if (!sim.projects.has(input.projectId)) return [200, { data: null, errors: [{ message: 'Entity not found: Project' }] }];
      const document = { id: randomUUID(), title: input.title, content: input.content };
      sim.documents.set(input.projectId, [...(sim.documents.get(input.projectId) ?? []), document]);

      return [200, { data: { documentCreate: { success: true, document: { id: document.id, url: `https://linear.app/northwind/document/${document.id}` } } } }];
    }
    default:
      return null;
  }
}

interface WithProjects<P> {
  readonly projects: Map<string, P>;
  projectNode(project: P): { issues: { nodes: unknown[] } };
}

const WORKS_PAGE = 100;

// What an issue of a project brings with it: its attachments, and the issues that block it (#1146).
export const linksOf = (issue: { blockedBy?: string[] }, attached?: ReadonlyMap<string, unknown>) => ({
  attachments: { nodes: [...(attached?.keys() ?? [])].map((url) => ({ url })) },
  inverseRelations: { nodes: (issue.blockedBy ?? []).map((by) => ({ type: 'blocks', issue: { id: by } })) },
});

// A page of a project's issues, as an import reads them (#1292).
export function projectWorks<P>(sim: WithProjects<P>, id: string, after: unknown): { data: unknown } {
  const project = sim.projects.get(id);
  if (!project) return { data: { project: null } };

  const all = sim.projectNode(project).issues.nodes;
  const from = Number(after ?? 0);
  const nodes = all.slice(from, from + WORKS_PAGE);
  const hasNextPage = from + nodes.length < all.length;

  return { data: { project: { issues: { nodes, pageInfo: { hasNextPage, endCursor: hasNextPage ? String(from + nodes.length) : null } } } } };
}
