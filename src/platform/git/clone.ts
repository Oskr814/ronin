import { dirname, join } from 'node:path';
import { host } from '../host/host.js';
import { log } from '../logger.js';

// A repo added from Ajustes (#662) cloned where its entry says, as
// docker/entrypoint.sh's clone_missing does at the start: over https, with
// the git credentials the container has. One already there is left alone.
export async function cloneIfMissing(repo: string, path: string): Promise<'there' | 'cloned'> {
  if (await host().fs.exists(join(path, '.git'))) return 'there';
  await host().fs.mkdir(dirname(path), { recursive: true });
  log.info(`repositorios: clonando ${repo} en ${path}`);
  await host().exec('git', ['clone', '--quiet', `https://github.com/${repo}.git`, path], { timeout: 30 * 60_000 });
  log.info(`repositorios: ${repo} clonado en ${path}`);
  return 'cloned';
}
