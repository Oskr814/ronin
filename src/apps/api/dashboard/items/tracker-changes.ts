import type { ExternalWork } from '@platform/integrations/contract/issues.js';

// What changed of an issue in its tracker since a person saw it (#1146):
// asked before delegating one from its page, or several from their project's.

// How its page showed it. `assignee` undefined: the page didn't say.
export interface SeenIssue {
  state: string;
  assignee?: string | null;
}

// Its title and its text aren't here: the run reads them as they are.
export function changesOf(seen: SeenIssue, now: { state: string; assignee: string | null }): string[] {
  const changes: string[] = [];
  if (seen.assignee !== undefined && now.assignee !== seen.assignee)
    changes.push(now.assignee ? `Ahora está a nombre de ${now.assignee}` : 'Quedó sin asignar');
  if (now.state !== seen.state) changes.push(`Pasó a «${now.state}»`);

  return changes;
}

// Who has it, as the pages say it.
export const assigneeOf = (work: Pick<ExternalWork, 'assignee'>): string | null => work.assignee?.login ?? null;
