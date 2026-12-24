import { ActionRefused, type ActionInput } from '@platform/actions/catalog.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { loadRepos } from '@platform/config/repos.js';
import { maskCredentials } from '@platform/mask-credentials.js';
import { can, teamAccess } from '@domains/access/team.js';
import { serviceLogs } from '@domains/runtime/app.js';
import { previewVarsOf } from '@domains/runtime/preview-vars.js';
import { failureLogs } from './repair.js';
import { readPreviewOf } from './state.js';

// What a PR's preview printed, as someone asks for it in the chat (#1146):
// the end of its services' logs and of its processes', while it's up. As
// exec.ts, who may read it is checked now.

const LINES = 100;
const MAX_CHARS = 16_000;

export async function logsOfPreview(prNumber: number, by: string, { service, lines }: ActionInput<'preview.logs'>): Promise<{ log: string }> {
  const access = await teamAccess({ login: by }, await loadRepos());
  // tone: keep, an answer to the agent.
  if (!can(access, activeRepo().productRepo, 'acciones')) throw new ActionRefused('quien te escribió no tiene permiso de acciones en este repositorio');

  const preview = await readPreviewOf(prNumber);
  // tone: keep, an answer to the agent.
  if (preview?.status !== 'up') throw new ActionRefused('la preview no está arriba: si no levantó, read.preview dice por qué');

  const vars = await previewVarsOf(prNumber);
  const services = await serviceLogs(preview.dir, service ? [service] : 'all', vars, lines ?? LINES).catch(() => {
    // tone: keep, an answer to the agent.
    throw new ActionRefused(service ? `no se pudo leer el log de ${service}: ¿es un servicio de su compose?` : 'no se pudieron leer los logs de la preview');
  });
  const processes = service ? '' : await failureLogs(preview.dir, vars);
  // Masked before it's cut: half a credential has no shape.
  const text = [processes, services]
    .filter((part) => part.trim())
    .map(maskCredentials)
    .join('\n\n');

  // tone: keep, an answer to the agent.
  return { log: text.length > MAX_CHARS ? `[…principio recortado]\n${text.slice(-MAX_CHARS)}` : text || 'No imprimió nada.' };
}
