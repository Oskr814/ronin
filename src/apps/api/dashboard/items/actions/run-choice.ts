import { checkRunChoice } from '@domains/workspaces/run-choices.js';
import type { RunChoice } from '@domains/model/work-run.js';
import { ActionError } from './view.js';

// What Delegar a ronin runs the work with (#1137), one its workspace offers; none: the workspace's.
export type AskedRun = { agent: string; level?: string; model?: string };

export async function checkRun(repo: string, run: AskedRun | undefined): Promise<RunChoice | undefined> {
  if (!run) return undefined;

  const checked = await checkRunChoice(repo, run);
  if (!checked) throw new ActionError('Ese modelo no está disponible para este repositorio. Vuelve a abrir Delegar a ronin.');

  return checked;
}
