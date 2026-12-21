import { randomUUID } from 'node:crypto';

// A project's documents in the Linear simulator (simulator.ts, #1141): the
// spec's files, as documentCreate leaves them and a project's documents
// read them, as a status and a body. null: an operation of another kind.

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
