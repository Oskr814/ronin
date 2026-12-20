import { ActionRefused, type ActionInput } from '@platform/actions/catalog.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { loadRepos } from '@platform/config/repos.js';
import { can, teamAccess } from '@domains/access/team.js';
import { checkoutAgent } from '@domains/runtime/app.js';
import { appStack } from '@domains/runtime/services.js';
import { readPreviewOf } from './state.js';
import { previewVarsOf } from '@domains/runtime/preview-vars.js';

// A command in a service of the stack of a PR's preview, as someone asks
// for it in the chat (`app.exec`): to read or change its data. Whether the
// preview is up and whether that person may act in the repository is read
// now: what the chat's page offered them may be from a while ago.
export async function execInPreview(prNumber: number, by: string, input: ActionInput<'app.exec'>): Promise<{ exitCode: number; output: string }> {
  const access = await teamAccess({ login: by }, await loadRepos());
  // tone: keep, an answer to the agent.
  if (!can(access, activeRepo().productRepo, 'acciones')) throw new ActionRefused('quien te escribió no tiene permiso de acciones en este repositorio');

  const preview = await readPreviewOf(prNumber);
  // tone: keep, an answer to the agent.
  if (preview?.status !== 'up') throw new ActionRefused('la preview no está arriba: primero se levanta con preview.up');

  const { service, command, oneOff, stdin } = input;

  return appStack(preview.dir, await checkoutAgent(preview.dir), () => previewVarsOf(prNumber)).exec(service, command, oneOff, stdin);
}
