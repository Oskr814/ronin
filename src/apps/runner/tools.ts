import { createHash } from 'node:crypto';
import { arch } from 'node:os';
import { join } from 'node:path';
import { runSteps, toolsOf, type AgentTools } from '@platform/agents/agent-setup/build.js';
import type { AgentUser } from '@platform/agents/own-user.js';
import { host } from '@platform/host/host.js';
import type { RemoteRun } from '@platform/runners/protocol.js';
import { alone, baseCopy } from './checkout.js';

// A repo's environment (`agent.setup`, #1044) on this machine (#1340),
// prepared by the first run that needs it and kept for the rest, which only
// read it. If it can't be prepared, the run goes on in the central node.

const KEPT = 2;
const RETRY_MS = 60 * 60_000;
const READY = '.ronin-ready';

const failed = new Map<string, number>();

export async function prepareTools(
  dataDir: string,
  work: string,
  run: RemoteRun,
  user: AgentUser | null,
  say: (text: string) => void,
): Promise<AgentTools | null> {
  if (!run.tools) return null;

  const { setup, key, baseSha } = run.tools;
  if (!/^[0-9a-f]{16}$/.test(key)) throw new Error('la corrida trae un entorno inválido');
  const all = join(dataDir, 'tools', createHash('sha256').update(run.cloneUrl).digest('hex').slice(0, 16));
  const dir = join(all, `${arch()}-${key}`);
  const ready = () => host().fs.exists(join(dir, READY));

  await alone(dir, async () => {
    if (await ready()) return;
    if (Date.now() - (failed.get(dir) ?? 0) < RETRY_MS)
      throw new Error('el entorno del repositorio no se pudo preparar en esta máquina hace menos de una hora');

    say('Prepara el entorno del repositorio en esta máquina. Se hace una vez.');
    try {
      await host().fs.rm(dir, { recursive: true, force: true });
      await host().fs.mkdir(join(dir, 'home'), { recursive: true });
      await baseCopy(dataDir, run.cloneUrl, baseSha, work);
      if (user) await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, dir, work]);
      await runSteps(setup, { dir, work, logFile: `${dir}.log`, user });

      if (user) await host().exec('chown', ['-R', '0:0', dir]);
      await host().exec('chmod', ['-R', 'u+rwX,go+rX,go-w', dir]);
      await host().fs.writeFile(join(dir, READY), new Date().toISOString());
      await prune(all);
    } catch (error) {
      failed.set(dir, Date.now());
      await host().fs.rm(dir, { recursive: true, force: true });
      throw new Error(`no se pudo preparar el entorno del repositorio: ${(error as Error).message.slice(0, 500)}`, { cause: error });
    } finally {
      await host().fs.rm(work, { recursive: true, force: true });
    }
  });

  return toolsOf(setup, dir, 'ready');
}

async function prune(all: string): Promise<void> {
  const versions: Array<{ dir: string; at: string }> = [];
  for (const name of await host().fs.readdir(all)) {
    const at = await host()
      .fs.readFile(join(all, name, READY), 'utf8')
      .catch(() => null);
    if (at) versions.push({ dir: join(all, name), at });
  }
  for (const { dir } of versions.sort((a, b) => b.at.localeCompare(a.at)).slice(KEPT)) await host().fs.rm(dir, { recursive: true, force: true });
}
