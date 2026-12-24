import { readFile } from 'node:fs/promises';
import { connect, createServer, type Server } from 'node:net';
import { dirname, join } from 'node:path';
import { composeServices } from '@domains/runtime/compose-services.js';
import { ActionRefused } from '@platform/actions/catalog.js';
import type { RunServices } from '@platform/actions/executors.js';
import type { AgentUser } from '@platform/agents/own-user.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import type { RemoteRun } from '@platform/runners/protocol.js';
import { baseCopy } from './checkout.js';

// The services of a run's tests on this machine (#1340), in the runner's
// own Docker (compose.runner.yml), never the machine's. That Docker is
// another container: its ports are brought to this one's localhost, where
// the tests expect them.

export function machineServices(dataDir: string, base: string, checkoutDir: string, run: RemoteRun, user: AgentUser | null): RunServices {
  const docker = process.env.DOCKER_HOST;
  // tone: keep, an answer to the agent.
  const none = async () => Promise.reject(new ActionRefused('esta máquina no tiene Docker: haz lo que puedas sin los servicios y dilo en tu reporte'));
  if (!docker) return { up: none, run: none, close: async () => {} };

  const { baseSha, manifest } = run.work!.services;
  const services = composeServices({
    checkoutDir,
    owner: user,
    baseDir: base,
    prepare: async () => {
      await baseCopy(dataDir, run.cloneUrl, baseSha, base);

      return (
        manifest ??
        (await host()
          .fs.readFile(join(base, 'ronin.app.json'), 'utf8')
          .catch(() => null))
      );
    },
    discard: () => host().fs.rm(base, { recursive: true, force: true }),
    publishOn: '0.0.0.0',
  });
  const forwards = new Map<number, Server>();

  return {
    async up(names) {
      const ports = await services.up(names);
      const address = await dockerAddress(docker);
      for (const port of Object.values(ports).flatMap(Object.values)) if (!forwards.has(port)) forwards.set(port, await forward(port, address));

      return ports;
    },
    run: (service, command) => services.run(service, command),
    async close() {
      for (const server of forwards.values()) server.close();
      await services.close();
    },
  };
}

// Where the Docker service answers: it leaves it next to its socket.
async function dockerAddress(docker: string): Promise<string> {
  return (await readFile(join(dirname(new URL(docker).pathname), 'address'), 'utf8')).trim().split(/\s+/)[0];
}

export async function forward(port: number, address: string): Promise<Server> {
  const server = createServer((from) => {
    const to = connect(port, address);
    const end = () => (from.destroy(), to.destroy());
    from.on('error', end).on('close', end);
    to.on('error', end).on('close', end);
    from.pipe(to).pipe(from);
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  // It never keeps the service on.
  server.unref();

  return server;
}

// When the runner starts: what a run cut halfway left up, and images nobody
// used in a week. Its Docker has nothing else.
export async function tidyDocker(): Promise<void> {
  if (!process.env.DOCKER_HOST) return;

  const docker = (...args: string[]) => host().exec('docker', args);
  try {
    const left = (await docker('ps', '-aq')).stdout.split('\n').filter(Boolean);
    if (left.length) await docker('rm', '-f', '-v', ...left);
    await docker('system', 'prune', '-af', '--filter', 'until=168h');
    await docker('volume', 'prune', '-af');
  } catch (error) {
    log.info(`No se pudo ordenar el Docker del runner: ${(error as Error).message.split('\n')[0]}`);
  }
}
