import { dirname, join } from 'node:path';
import { defaultGithubToken } from '../config/config.js';
import { host } from '../host/host.js';
import { identityOf } from '../integrations/registry/identities.js';
import { log } from '../logger.js';

// A repo added from Ajustes (#662) cloned where its entry says, as
// docker/entrypoint.sh's clone_missing does at the start: over https. With
// its workspace's GitHub (#688), its App or its token, when it has one —
// the installation's can't see a repo of another workspace's App — and with
// the installation's otherwise. The token goes by the environment, never in
// the command line nor in the clone's config. One already there is left alone.
export async function cloneIfMissing(repo: string, path: string): Promise<'there' | 'cloned'> {
  if (await host().fs.exists(join(path, '.git'))) return 'there';
  await host().fs.mkdir(dirname(path), { recursive: true });
  log.info(`repositorios: clonando ${repo} en ${path}`);
  const token = identityOf(repo)?.token || defaultGithubToken();
  const helper = token
    ? ['-c', 'credential.helper=', '-c', 'credential.helper=!f() { echo username=x-access-token; echo "password=$RONIN_CLONE_TOKEN"; }; f']
    : [];
  await host().exec('git', [...helper, 'clone', '--quiet', `https://github.com/${repo}.git`, path], {
    timeout: 30 * 60_000,
    ...(token ? { env: { ...process.env, RONIN_CLONE_TOKEN: token } } : {}),
  });
  log.info(`repositorios: ${repo} clonado en ${path}`);
  return 'cloned';
}

// Before a pass on a repo (#688): one that couldn't be cloned when it was
// added or at the start (its workspace's GitHub wasn't there yet) is cloned
// now. False when it still can't be: the pass waits for the next one.
export async function ensureCloned(repo: string, path: string): Promise<boolean> {
  try {
    await cloneIfMissing(repo, path);
    return true;
  } catch (error) {
    log.error(`repositorios: ${repo} no está clonado y no se pudo clonar en ${path}; se vuelve a intentar en la próxima pasada`, error);
    return false;
  }
}
